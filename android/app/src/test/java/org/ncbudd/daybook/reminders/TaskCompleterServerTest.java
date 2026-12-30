package org.ncbudd.daybook.reminders;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.function.Function;

import org.ncbudd.daybook.util.RawServer;

/** Daybook: Done against a server that redirects or refuses (AND-4). */
public class TaskCompleterServerTest {
    private static final long DUE = 1791788400000L; // 2026-10-12T07:00:00Z
    private static final String TASK = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:t1\r\nSUMMARY:Pay rent\r\n"
        + "DUE:20261012T070000Z\r\nSTATUS:NEEDS-ACTION\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
    private static final String MULTISTATUS = "<?xml version=\"1.0\" encoding=\"utf-8\"?>"
        + "<D:multistatus xmlns:D=\"DAV:\" xmlns:C=\"urn:ietf:params:xml:ns:caldav\"><D:response><D:href>/cal/t1.ics</D:href>"
        + "<D:propstat><D:prop><D:getetag>\"e1\"</D:getetag><C:calendar-data><![CDATA[" + TASK + "]]></C:calendar-data></D:prop>"
        + "<D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>";

    private static String answer(int code, String reason, String location, String body) {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        return "HTTP/1.1 " + code + " " + reason + "\r\n"
            + (location != null ? "Location: " + location + "\r\n" : "")
            + "Content-Length: " + bytes.length + "\r\n"
            + (bytes.length > 0 ? "Content-Type: application/xml; charset=utf-8\r\n" : "")
            + "\r\n" + body;
    }

    /** A server answering request after request on each connection, by the request line. */
    private static RawServer server(Function<String, String> answers) throws IOException {
        RawServer.Script script = c -> {
            String line;
            while ((line = c.readRequest()) != null) c.write(answers.apply(line));
        };
        return new RawServer(script, script, script, script, script, script, script, script);
    }

    private static TaskCompleter completer() {
        return new TaskCompleter("anna", "secret", CalDavFetcher.CLIENT);
    }

    @Test(timeout = 10000)
    public void followsRedirectsWithinTheServerForTheQueryAndThePut() throws Exception {
        try (RawServer server = server(line -> {
            if (line.startsWith("REPORT /cal ")) return answer(301, "Moved Permanently", "/cal/", "");
            if (line.startsWith("REPORT /cal/ ")) return answer(207, "Multi-Status", null, MULTISTATUS);
            if (line.startsWith("PUT /cal/t1.ics ")) return answer(308, "Permanent Redirect", "/moved/t1.ics", "");
            if (line.startsWith("PUT /moved/t1.ics ")) return answer(204, "No Content", null, "");
            return answer(500, "Unexpected", null, "");
        })) {
            assertEquals(TaskCompleter.Outcome.DONE, completer().complete(server.url("/cal"), "t1", DUE, DUE + 60000));
            assertEquals(2, server.count("REPORT"));
            assertEquals(2, server.count("PUT"));
        }
    }

    @Test(timeout = 10000)
    public void aRedirectToAnotherServerIsRefused() throws Exception {
        try (RawServer server = server(line -> answer(302, "Found", "https://evil.example.com/cal/", ""))) {
            try {
                completer().complete(server.url("/cal/"), "t1", DUE, DUE);
                fail("Followed the redirect");
            } catch (IOException expected) {
                assertTrue(!(expected instanceof TaskCompleter.PermanentException));
            }
        }
    }

    @Test(timeout = 10000)
    public void aRefusalForGoodIsNotRetried() throws Exception {
        try (RawServer server = server(line -> line.startsWith("REPORT") ? answer(401, "Unauthorized", null, "") : answer(500, "Unexpected", null, ""))) {
            try {
                completer().complete(server.url("/cal/"), "t1", DUE, DUE);
                fail("Accepted a 401");
            } catch (TaskCompleter.PermanentException expected) {
                assertEquals("HTTP 401", expected.getMessage());
            }
        }
        try (RawServer server = server(line -> line.startsWith("REPORT") ? answer(207, "Multi-Status", null, MULTISTATUS) : answer(403, "Forbidden", null, ""))) {
            try {
                completer().complete(server.url("/cal/"), "t1", DUE, DUE);
                fail("Accepted a 403");
            } catch (TaskCompleter.PermanentException expected) {
                assertEquals(1, server.count("PUT"));
            }
        }
    }

    @Test(timeout = 10000)
    public void passingTroubleIsRetriedLater() throws Exception {
        try (RawServer server = server(line -> answer(503, "Service Unavailable", null, ""))) {
            try {
                completer().complete(server.url("/cal/"), "t1", DUE, DUE);
                fail("Accepted a 503");
            } catch (IOException expected) {
                assertTrue(!(expected instanceof TaskCompleter.PermanentException));
            }
        }
    }

    @Test(timeout = 10000)
    public void aTaskGoneBeforeThePutIsAlreadyDealtWith() throws Exception {
        int[] reports = {0};
        try (RawServer server = server(line -> {
            if (line.startsWith("REPORT")) {
                reports[0]++;
                return answer(207, "Multi-Status", null, reports[0] == 1 ? MULTISTATUS : "<D:multistatus xmlns:D=\"DAV:\"/>");
            }
            return answer(404, "Not Found", null, "");
        })) {
            assertEquals(TaskCompleter.Outcome.ALREADY, completer().complete(server.url("/cal/"), "t1", DUE, DUE));
        }
    }

    @Test(timeout = 10000)
    public void aServerThatClosesAfterEachAnswerGetsTheDoneAtOnce() throws Exception {
        RawServer.Script one = c -> {
            String line = c.readRequest();
            if (line == null) return;
            String answer = line.startsWith("REPORT") ? answer(207, "Multi-Status", null, MULTISTATUS) : answer(204, "No Content", null, "");
            // As Radicale's own server: nothing says that the connection ends here.
            c.write(answer.replace("HTTP/1.1", "HTTP/1.0"));
        };
        for (int i = 0; i < 5; i++) {
            try (RawServer server = new RawServer(one, one, one, one)) {
                TaskCompleter completer = new TaskCompleter("anna", "secret", TaskDoneWorker.WRITE_CLIENT);
                assertEquals(TaskCompleter.Outcome.DONE, completer.complete(server.url("/cal/"), "t1", DUE, DUE + 60000));
                assertEquals(1, server.count("PUT"));
            }
        }
    }

    // ---- a repeating task

    private static final long LATER = DUE + 60000;

    private static String weekly(String due, String more) {
        return MULTISTATUS.replace("DUE:20261012T070000Z", "DUE:" + due + "\r\nRRULE:FREQ=WEEKLY" + more);
    }

    private static String uid(String due) {
        return TaskCompleter.recordUid(okhttp3.HttpUrl.get("http://x/cal/"), "BEGIN:VTODO\r\nUID:t1\r\nDUE:" + due + "\r\nEND:VTODO\r\n", "t1");
    }

    @Test(timeout = 10000)
    public void aRepeatingTaskMovesOnAndLeavesTheDateDoneBehind() throws Exception {
        try (RawServer server = server(line -> line.startsWith("REPORT") ? answer(207, "Multi-Status", null, weekly("20261012T070000Z", "")) : answer(201, "Created", null, ""))) {
            assertEquals(TaskCompleter.Outcome.DONE, completer().complete(server.url("/cal/"), "t1", DUE, LATER));
            assertEquals(3, server.requests.size());
            assertEquals("PUT /cal/" + uid("20261012T070000Z") + ".ics HTTP/1.1", server.requests.get(1));
            assertEquals("PUT /cal/t1.ics HTTP/1.1", server.requests.get(2));
        }
    }

    @Test(timeout = 10000)
    public void aTryThatEndedHalfwayIsFinishedByTheNextOneWithoutASecondRecord() throws Exception {
        boolean[] recorded = {false};
        boolean[] down = {true};
        try (RawServer server = server(line -> {
            if (line.startsWith("REPORT")) return answer(207, "Multi-Status", null, weekly("20261012T070000Z", ""));
            if (line.startsWith("PUT /cal/t1.ics ")) return down[0] ? answer(503, "Service Unavailable", null, "") : answer(204, "No Content", null, "");
            if (recorded[0]) return answer(412, "Precondition Failed", null, "");
            recorded[0] = true;
            return answer(201, "Created", null, "");
        })) {
            try {
                completer().complete(server.url("/cal/"), "t1", DUE, LATER);
                fail("Accepted a 503");
            } catch (IOException expected) {
                assertTrue(!(expected instanceof TaskCompleter.PermanentException));
            }
            down[0] = false;
            assertEquals(TaskCompleter.Outcome.DONE, completer().complete(server.url("/cal/"), "t1", DUE, LATER + 30000));
            // The same address both times, and it is not taken away again.
            assertEquals(server.requests.get(1), server.requests.get(4));
            assertEquals(0, server.count("DELETE"));
        }
    }

    @Test(timeout = 10000)
    public void aTaskMovedOnElsewhereInTheMeantimeIsLeftAsItIs() throws Exception {
        int[] reports = {0};
        try (RawServer server = server(line -> {
            if (line.startsWith("REPORT")) return answer(207, "Multi-Status", null, weekly(reports[0]++ == 0 ? "20261012T070000Z" : "20261019T070000Z", ""));
            if (line.startsWith("PUT /cal/t1.ics ")) return answer(412, "Precondition Failed", null, "");
            return answer(line.startsWith("DELETE") ? 204 : 201, "OK", null, "");
        })) {
            assertEquals(TaskCompleter.Outcome.ALREADY, completer().complete(server.url("/cal/"), "t1", DUE, LATER));
            // The other device left its own record of that date.
            assertEquals("DELETE /cal/" + uid("20261012T070000Z") + ".ics HTTP/1.1", server.requests.get(server.requests.size() - 1));
            assertEquals(1, server.count("PUT /cal/t1.ics"));
        }
    }

    @Test(timeout = 10000)
    public void aRefusedRecordDoesNotKeepTheTaskFromMovingOn() throws Exception {
        try (RawServer server = server(line -> {
            if (line.startsWith("REPORT")) return answer(207, "Multi-Status", null, weekly("20261012T070000Z", ""));
            return line.startsWith("PUT /cal/t1.ics ") ? answer(204, "No Content", null, "") : answer(403, "Forbidden", null, "");
        })) {
            assertEquals(TaskCompleter.Outcome.DONE, completer().complete(server.url("/cal/"), "t1", DUE, LATER));
        }
    }

    @Test(timeout = 10000)
    public void theLastDateCompletesTheTaskItself() throws Exception {
        try (RawServer server = server(line -> line.startsWith("REPORT") ? answer(207, "Multi-Status", null, weekly("20261012T070000Z", ";COUNT=1")) : answer(204, "No Content", null, ""))) {
            assertEquals(TaskCompleter.Outcome.DONE, completer().complete(server.url("/cal/"), "t1", DUE, LATER));
            assertEquals(1, server.count("PUT"));
        }
    }

    @Test(timeout = 10000)
    public void aRuleThePhoneDoesNotKnowChangesNothingAndIsLeftToTheApp() throws Exception {
        try (RawServer server = server(line -> line.startsWith("REPORT") ? answer(207, "Multi-Status", null, weekly("20261012T070000Z", ";BYSETPOS=1")) : answer(500, "Unexpected", null, ""))) {
            assertEquals(TaskCompleter.Outcome.NEEDS_APP, completer().complete(server.url("/cal/"), "t1", DUE, LATER));
            assertEquals(0, server.count("PUT"));
        }
    }
}
