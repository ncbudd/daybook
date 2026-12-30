package org.ncbudd.daybook.reminders;

import java.time.DateTimeException;
import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.Month;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Daybook: the next date of a repeating task whose current one was marked done
 * on a notification, so that Done is finished without the app (TaskCompleter).
 * It must come out as when the task is ticked in the app: setTaskCompleted in
 * src/lib/ical/tasks.ts, and both are held to the cases in
 * src/test/resources/repeating-done.json. The rules Daybook's own editor writes
 * are known here, and the plain ones of other apps; whatever else a rule says,
 * the app works it out when it next runs.
 */
final class TaskRepeat {
    private static final String MOVED_TO = "X-DAYBOOK-MOVED-TO";
    private static final String RULE_DUE = "X-DAYBOOK-RULE-DUE";
    private static final String RULE_START = "X-DAYBOOK-RULE-DTSTART";
    private static final DateTimeFormatter DATE = DateTimeFormatter.ofPattern("yyyyMMdd", Locale.ROOT);
    private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss", Locale.ROOT);
    /** Months, weeks or days looked through for the next date; a rule that needs more is not one a task has. */
    private static final int MAX_STEPS = 20_000;

    private TaskRepeat() {}

    static final class Step {
        /** The calendar text with the task on its next date; null when the date done was the last. */
        final String ics;

        Step(String ics) {
            this.ics = ics;
        }
    }

    /** What the phone leaves to the app. */
    private static final class Unknown extends Exception {
        Unknown() {
            super(null, null, false, false);
        }
    }

    /** The task moved on to its next date; null when the app has to do it. */
    static Step next(String ics, long now) {
        try {
            return advance(ics, now);
        } catch (Unknown | DateTimeException | ArithmeticException e) {
            return null;
        }
    }

    // -------------------------------------------------------------------------
    // The task's dates

    private enum Kind { DATE, FLOATING, UTC, ZONE }

    /** A date of the task: its line, and the moment it stands for. */
    private static final class When {
        final String line;
        final Kind kind;
        final String tzid;
        final ZoneId zone;
        final long millis;

        When(String line) throws Unknown {
            IcsMini.Prop prop = prop(line);
            IcsMini.Time time = IcsMini.parseTime(prop);
            if (time == null || time.unresolvedZone) throw new Unknown();
            this.line = line;
            this.millis = time.millis;
            this.tzid = prop.param("TZID");
            if (time.allDay) kind = Kind.DATE;
            else if (time.floating) kind = Kind.FLOATING;
            else kind = prop.value.trim().endsWith("Z") ? Kind.UTC : Kind.ZONE;
            zone = kind == Kind.UTC ? ZoneOffset.UTC : kind == Kind.ZONE ? IcsMini.zoneOf(tzid).toZoneId() : device();
        }

        LocalDateTime local() {
            return LocalDateTime.ofInstant(Instant.ofEpochMilli(millis), zone);
        }

        boolean sameKind(When other) {
            return kind == other.kind && (kind != Kind.ZONE || tzid.equals(other.tzid));
        }

        /** The property {@code name} at {@code at}, written as this date is: its zone, or none. */
        String at(String name, LocalDateTime at) {
            switch (kind) {
                case DATE: return name + ";VALUE=DATE:" + DATE.format(at);
                case UTC: return name + ":" + TIME.format(at) + "Z";
                case ZONE: return name + ";TZID=" + (tzid.matches("[^:;,]*") ? tzid : '"' + tzid + '"') + ":" + TIME.format(at);
                default: return name + ":" + TIME.format(at);
            }
        }
    }

    private static ZoneId device() {
        return TimeZone.getDefault().toZoneId();
    }

    /** The day on the phone's own calendar. */
    private static LocalDate day(long millis) {
        return LocalDateTime.ofInstant(Instant.ofEpochMilli(millis), device()).toLocalDate();
    }

    private static IcsMini.Prop prop(String line) throws Unknown {
        List<IcsMini.Component> read = IcsMini.parse("BEGIN:X\r\n" + line + "\r\nEND:X\r\n");
        if (read.isEmpty() || read.get(0).props.size() != 1) throw new Unknown();
        return read.get(0).props.get(0);
    }

    /** The moment {@code at} on the clock of {@code zone}; none in the hour the clocks skip, where apps differ. */
    private static long millis(LocalDateTime at, ZoneId zone) throws Unknown {
        if (zone.getRules().getValidOffsets(at).isEmpty()) throw new Unknown();
        return at.atZone(zone).toInstant().toEpochMilli();
    }

    private static Step advance(String ics, long now) throws Unknown {
        List<String> lines = TaskCompleter.unfold(ics);
        int[] range = TaskCompleter.taskRange(lines);
        if (range == null) throw new Unknown();
        // A date of the series changed on its own beside the task: no app writes one for a task that moves on.
        for (String line : lines) if (TaskCompleter.name(line).equals("RECURRENCE-ID")) throw new Unknown();

        Map<String, String> own = new HashMap<>();
        List<String> excluded = new ArrayList<>();
        boolean fromStart = false;
        int depth = 0;
        for (int i = range[0] + 1; i < range[1]; i++) {
            String line = lines.get(i);
            String n = TaskCompleter.name(line);
            if (n.equals("BEGIN")) depth++;
            else if (n.equals("END")) depth--;
            else if (depth > 0) {
                if (n.equals("TRIGGER")) fromStart |= countsFromStart(line);
            } else if (n.equals("EXDATE")) excluded.add(line);
            else if (n.equals("RDATE") || n.equals("EXRULE") || n.equals("DURATION")) throw new Unknown();
            else if (own.put(n, line) != null && Arrays.asList("DUE", "DTSTART", "RRULE", MOVED_TO, RULE_DUE, RULE_START).contains(n)) throw new Unknown();
        }
        if (!own.containsKey("DUE") || !own.containsKey("RRULE")) throw new Unknown();

        When shownDue = new When(own.get("DUE"));
        When shownStart = own.containsKey("DTSTART") ? new When(own.get("DTSTART")) : null;
        Rule rule = new Rule(TaskCompleter.value(own.get("RRULE")));

        // This date was moved on its own (ruleDates in tasks.ts): the rule goes on from the one it gave.
        When due = shownDue;
        When start = shownStart;
        long movedTo = Long.MIN_VALUE;
        When to = ruleDate(own.get(MOVED_TO));
        When ruleDue = ruleDate(own.get(RULE_DUE));
        When ruleStart = ruleDate(own.get(RULE_START));
        if (to != null && (to.kind == Kind.DATE) == (due.kind == Kind.DATE) && to.millis == due.millis && (ruleDue != null || ruleStart != null)) {
            if (ruleDue == null) throw new Unknown();
            movedTo = due.millis;
            due = ruleDue;
            start = ruleStart;
            // The end took the form of the date moved to; what day it then means is the app's to say.
            if (rule.until != null && !due.sameKind(shownDue)) throw new Unknown();
        }
        if (start != null && !start.sameKind(due)) throw new Unknown();
        When anchor = start != null ? start : due;
        if (!rule.endsLike(anchor.kind)) throw new Unknown();

        long offset = due.millis - anchor.millis;
        // An all-day task due today is not overdue yet.
        long today = anchor.kind == Kind.DATE
            ? day(now).atStartOfDay(device()).toInstant().toEpochMilli()
            : now;
        long after = Math.max(today, Math.max(anchor.millis, movedTo) + 1);
        Set<Long> out = new HashSet<>();
        for (String line : excluded) out.addAll(times(line));

        Dates dates = new Dates(rule, anchor);
        LocalDateTime next = dates.next();
        if (next != null && next.equals(anchor.local())) next = dates.next();
        int passed = 1;
        while (next != null && (millis(next, anchor.zone) + offset < after || out.contains(millis(next, anchor.zone)))) {
            next = dates.next();
            passed++;
        }
        if (next == null || (rule.count > 0 && passed >= rule.count)) return new Step(null);

        LocalDateTime nextDue = next;
        if (start != null) nextDue = keepDistance(millis(next, anchor.zone), start.millis, due.millis, due.zone);
        // A reminder counted from the start would come at another time before the due date than now; the app writes that out.
        long lead = shownStart == null ? 0 : shownDue.millis - shownStart.millis;
        if (fromStart && lead != (start == null ? 0 : millis(nextDue, due.zone) - millis(next, anchor.zone))) throw new Unknown();
        return new Step(write(lines, range, due.at("DUE", nextDue), start == null ? null : start.at("DTSTART", next), rule.after(own.get("RRULE"), passed), now));
    }

    /** A date kept beside a moved one. The app reads it only with its type, as it writes it. */
    private static When ruleDate(String line) throws Unknown {
        if (line == null) return null;
        String type = prop(line).param("VALUE");
        return "DATE".equalsIgnoreCase(type) || "DATE-TIME".equalsIgnoreCase(type) ? new When(line) : null;
    }

    /** The times of an EXDATE line, which can name several. */
    private static List<Long> times(String line) throws Unknown {
        String value = TaskCompleter.value(line);
        String head = line.substring(0, line.lastIndexOf(value));
        List<Long> out = new ArrayList<>();
        for (String one : value.split(",")) out.add(new When(head + one.trim()).millis);
        return out;
    }

    /** A reminder's trigger counted from the task's start, as RFC 5545 has it unless it says otherwise. */
    private static boolean countsFromStart(String line) throws Unknown {
        IcsMini.Prop trigger = prop(line);
        return !"END".equalsIgnoreCase(trigger.param("RELATED")) && IcsMini.parseDuration(trigger.value) != null;
    }

    /** As keepDistance in tasks.ts: as many calendar days after the start as before, at the due date's own time of day. */
    private static LocalDateTime keepDistance(long next, long start, long due, ZoneId dueZone) throws Unknown {
        LocalTime time = LocalDateTime.ofInstant(Instant.ofEpochMilli(due), device()).toLocalTime();
        LocalDateTime at = day(next).plusDays(ChronoUnit.DAYS.between(day(start), day(due))).atTime(time);
        return LocalDateTime.ofInstant(Instant.ofEpochMilli(millis(at, device())), dueZone);
    }

    private static String write(List<String> lines, int[] range, String due, String start, String rrule, long now) {
        String stamp = TaskCompleter.utc(now);
        StringBuilder sb = new StringBuilder();
        int sequence = 0;
        int depth = 0;
        for (int i = range[0] + 1; i < range[1]; i++) {
            String n = TaskCompleter.name(lines.get(i));
            if (n.equals("BEGIN")) depth++;
            else if (n.equals("END")) depth--;
            else if (depth == 0 && n.equals("SEQUENCE")) sequence = number(TaskCompleter.value(lines.get(i)));
        }
        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i);
            String n = TaskCompleter.name(line);
            if (i > range[0] && i < range[1]) {
                if (n.equals("BEGIN")) depth++;
                else if (n.equals("END")) depth--;
                else if (depth == 0) {
                    if (GONE.contains(n)) continue;
                    if (n.equals("RRULE")) line = rrule;
                }
            }
            TaskCompleter.fold(sb, line);
            if (i == range[0]) {
                if (start != null) TaskCompleter.fold(sb, start);
                TaskCompleter.fold(sb, due);
                TaskCompleter.fold(sb, "STATUS:NEEDS-ACTION");
                TaskCompleter.fold(sb, "DTSTAMP:" + stamp);
                TaskCompleter.fold(sb, "LAST-MODIFIED:" + stamp);
                TaskCompleter.fold(sb, "SEQUENCE:" + Math.max(1, sequence + 1));
            }
        }
        return sb.toString();
    }

    /** Written anew for the next date, or no longer true of it. */
    private static final Set<String> GONE = new HashSet<>(Arrays.asList(
        "DUE", "DTSTART", "STATUS", "COMPLETED", "PERCENT-COMPLETE", "DTSTAMP", "LAST-MODIFIED", "SEQUENCE", MOVED_TO, RULE_DUE, RULE_START));

    private static int number(String text) {
        try {
            return Integer.parseInt(text);
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    // -------------------------------------------------------------------------
    // The rule

    private static final Pattern DAY = Pattern.compile("([+-]?[1-5])?(MO|TU|WE|TH|FR|SA|SU)");
    private static final List<String> DAYS = Arrays.asList("MO", "TU", "WE", "TH", "FR", "SA", "SU");

    /** A weekday of a rule, and which one of the month: 2 the second, -1 the last, 0 every one. */
    private static final class Day {
        final int nth;
        final DayOfWeek day;

        Day(int nth, DayOfWeek day) {
            this.nth = nth;
            this.day = day;
        }
    }

    private static final class Rule {
        final String freq;
        int interval = 1;
        int count;
        String until;
        DayOfWeek weekStart = DayOfWeek.MONDAY;
        final List<Day> days = new ArrayList<>();
        final List<Integer> monthDays = new ArrayList<>();
        final List<Integer> months = new ArrayList<>();

        Rule(String text) throws Unknown {
            Map<String, String> parts = new HashMap<>();
            for (String part : text.toUpperCase(Locale.ROOT).split(";")) {
                if (part.isEmpty()) continue;
                int eq = part.indexOf('=');
                if (eq < 1 || parts.put(part.substring(0, eq).trim(), part.substring(eq + 1).trim()) != null) throw new Unknown();
            }
            freq = parts.remove("FREQ");
            for (Map.Entry<String, String> part : parts.entrySet()) {
                String value = part.getValue();
                switch (part.getKey()) {
                    case "INTERVAL": interval = between(value, 1, 1000); break;
                    case "COUNT": count = between(value, 1, 100_000); break;
                    case "UNTIL": until = value; break;
                    case "WKST":
                        if (!DAYS.contains(value)) throw new Unknown();
                        weekStart = DayOfWeek.of(DAYS.indexOf(value) + 1);
                        break;
                    case "BYDAY":
                        for (String day : value.split(",")) {
                            Matcher m = DAY.matcher(day.trim());
                            if (!m.matches()) throw new Unknown();
                            days.add(new Day(m.group(1) == null ? 0 : Integer.parseInt(m.group(1)), DayOfWeek.of(DAYS.indexOf(m.group(2)) + 1)));
                        }
                        break;
                    case "BYMONTHDAY":
                        for (String day : value.split(",")) {
                            int d = between(day.trim(), -31, 31);
                            if (d == 0) throw new Unknown();
                            monthDays.add(d);
                        }
                        break;
                    case "BYMONTH":
                        for (String month : value.split(",")) months.add(between(month.trim(), 1, 12));
                        break;
                    default: throw new Unknown();
                }
            }
            if (!known()) throw new Unknown();
        }

        private static int between(String text, int least, int most) throws Unknown {
            try {
                int n = Integer.parseInt(text);
                if (n >= least && n <= most) return n;
            } catch (NumberFormatException ignored) {
                // As one out of range.
            }
            throw new Unknown();
        }

        private boolean known() {
            boolean plainDays = true;
            for (Day d : days) plainDays &= d.nth == 0;
            if (!days.isEmpty() && !monthDays.isEmpty()) return false;
            if ("DAILY".equals(freq)) return monthDays.isEmpty() && months.isEmpty() && plainDays && (days.isEmpty() || interval == 1);
            if ("WEEKLY".equals(freq)) return monthDays.isEmpty() && months.isEmpty() && plainDays;
            if ("MONTHLY".equals(freq)) return months.isEmpty();
            return "YEARLY".equals(freq) && (!months.isEmpty() || (days.isEmpty() && monthDays.isEmpty()));
        }

        /** The end in the form that goes with the dates (RFC 5545 3.3.10). In another one, apps differ on the last day. */
        boolean endsLike(Kind kind) {
            if (until == null) return true;
            if (kind == Kind.DATE) return until.matches("\\d{8}");
            return until.matches(kind == Kind.FLOATING ? "\\d{8}T\\d{6}" : "\\d{8}T\\d{6}Z");
        }

        /** Whether {@code at}, a moment on the clock of {@code zone}, comes after the end. */
        boolean over(LocalDateTime at, ZoneId zone) {
            if (until == null) return false;
            if (until.length() == 8) return at.toLocalDate().isAfter(LocalDate.parse(until, DATE));
            LocalDateTime end = LocalDateTime.parse(until.substring(0, 15), TIME);
            return until.endsWith("Z") ? at.atZone(zone).toInstant().isAfter(end.toInstant(ZoneOffset.UTC)) : at.isAfter(end);
        }

        /** The RRULE line once {@code passed} of its dates are used up. */
        String after(String line, int passed) {
            return count == 0 ? line : line.replaceFirst("(?i)([:;]COUNT=)\\s*\\d+", "$1" + (count - passed));
        }
    }

    /** The dates a rule gives from {@code anchor} on, one after the other. */
    private static final class Dates {
        private final Rule rule;
        private final ZoneId zone;
        private final LocalDate first;
        private final LocalTime time;
        /** Those of the day, week, month or year under way. */
        private final List<LocalDate> ready = new ArrayList<>();
        private int step;
        private int given;

        Dates(Rule rule, When anchor) throws Unknown {
            this.rule = rule;
            this.zone = anchor.zone;
            this.first = anchor.local().toLocalDate();
            this.time = anchor.local().toLocalTime();
            // A day that some year's month does not have, such as 29 February: the app goes on on the first of the month after.
            if ("YEARLY".equals(rule.freq) && rule.days.isEmpty()) {
                for (int month : rule.months.isEmpty() ? Collections.singletonList(first.getMonthValue()) : rule.months) {
                    for (int day : rule.monthDays.isEmpty() ? Collections.singletonList(first.getDayOfMonth()) : rule.monthDays) {
                        if (Math.abs(day) > Month.of(month).minLength()) throw new Unknown();
                    }
                }
            }
        }

        LocalDateTime next() throws Unknown {
            if (rule.count > 0 && given >= rule.count) return null;
            while (ready.isEmpty()) {
                if (step >= MAX_STEPS) throw new Unknown();
                for (LocalDate day : period(step++)) if (!day.isBefore(first)) ready.add(day);
            }
            LocalDateTime at = ready.remove(0).atTime(time);
            if (rule.over(at, zone)) return null;
            given++;
            return at;
        }

        private Iterable<LocalDate> period(int n) {
            TreeSet<LocalDate> out = new TreeSet<>();
            long ahead = (long) n * rule.interval;
            switch (rule.freq) {
                case "DAILY": {
                    LocalDate day = first.plusDays(ahead);
                    boolean named = rule.days.isEmpty();
                    for (Day d : rule.days) named |= d.day == day.getDayOfWeek();
                    if (named) out.add(day);
                    break;
                }
                case "WEEKLY": {
                    LocalDate week = first.minusDays((first.getDayOfWeek().getValue() - rule.weekStart.getValue() + 7) % 7).plusWeeks(ahead);
                    if (rule.days.isEmpty()) out.add(first.plusWeeks(ahead));
                    for (Day d : rule.days) out.add(week.plusDays((d.day.getValue() - rule.weekStart.getValue() + 7) % 7));
                    break;
                }
                case "MONTHLY":
                    month(first.withDayOfMonth(1).plusMonths(ahead), out);
                    break;
                default: {
                    LocalDate year = first.withDayOfYear(1).plusYears(ahead);
                    if (rule.months.isEmpty()) month(year.withMonth(first.getMonthValue()), out);
                    for (int m : rule.months) month(year.withMonth(m), out);
                }
            }
            return out;
        }

        /** The rule's days of the month that begins on {@code begin}; one it does not have is passed over. */
        private void month(LocalDate begin, Set<LocalDate> out) {
            int length = begin.lengthOfMonth();
            for (Day d : rule.days) {
                int day = 1 + (d.day.getValue() - begin.getDayOfWeek().getValue() + 7) % 7;
                if (d.nth < 0) day += 7 * ((length - day) / 7 + 1 + d.nth);
                else if (d.nth > 0) day += 7 * (d.nth - 1);
                for (; day <= length; day += 7) {
                    if (day >= 1) out.add(begin.withDayOfMonth(day));
                    if (d.nth != 0) break;
                }
            }
            for (int d : rule.monthDays) {
                int day = d < 0 ? length + 1 + d : d;
                if (day >= 1 && day <= length) out.add(begin.withDayOfMonth(day));
            }
            if (rule.days.isEmpty() && rule.monthDays.isEmpty() && first.getDayOfMonth() <= length) out.add(begin.withDayOfMonth(first.getDayOfMonth()));
        }
    }

    // -------------------------------------------------------------------------
    // The date done

    private static final Set<String> KEPT = new HashSet<>(Arrays.asList("SUMMARY", "DESCRIPTION", "DUE", "DTSTART", "CATEGORIES", "PRIORITY"));

    /**
     * The date done, as a completed task of its own (completedCopy in
     * tasks.ts): what it was and when it was due, under the UID
     * {@code newUid}, without the rule and the reminders. Null when there is
     * no task in {@code ics}.
     */
    static String record(String ics, String newUid, long now) {
        List<String> lines = TaskCompleter.unfold(ics);
        int[] range = TaskCompleter.taskRange(lines);
        if (range == null) return null;
        List<String> out = new ArrayList<>(Arrays.asList("BEGIN:VCALENDAR", "PRODID:-//ncbudd.org//Daybook//EN", "VERSION:2.0", "CALSCALE:GREGORIAN"));
        // The zones its dates are in.
        boolean zone = false;
        for (int i = 0; i < lines.size(); i++) {
            String line = lines.get(i).trim();
            if (line.equalsIgnoreCase("BEGIN:VTIMEZONE")) zone = true;
            if (zone) out.add(lines.get(i));
            if (line.equalsIgnoreCase("END:VTIMEZONE")) zone = false;
        }
        String stamp = TaskCompleter.utc(now);
        out.addAll(Arrays.asList("BEGIN:VTODO", "UID:" + newUid, "CREATED:" + stamp, "DTSTAMP:" + stamp, "LAST-MODIFIED:" + stamp, "SEQUENCE:0",
            "STATUS:COMPLETED", "COMPLETED:" + stamp, "PERCENT-COMPLETE:100"));
        int depth = 0;
        for (int i = range[0] + 1; i < range[1]; i++) {
            String line = lines.get(i);
            String n = TaskCompleter.name(line);
            if (n.equals("BEGIN")) depth++;
            else if (n.equals("END")) depth--;
            else if (depth == 0 && (KEPT.contains(n) || (n.equals("RELATED-TO") && isParent(line)))) out.add(line);
        }
        out.addAll(Arrays.asList("END:VTODO", "END:VCALENDAR"));
        StringBuilder sb = new StringBuilder();
        for (String line : out) TaskCompleter.fold(sb, line);
        return sb.toString();
    }

    private static boolean isParent(String line) {
        try {
            String type = prop(line).param("RELTYPE");
            return type == null || type.equalsIgnoreCase("PARENT");
        } catch (Unknown e) {
            return false;
        }
    }
}
