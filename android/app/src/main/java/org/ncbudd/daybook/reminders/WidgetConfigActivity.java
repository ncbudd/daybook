package org.ncbudd.daybook.reminders;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.CompoundButton;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;
import androidx.appcompat.widget.SwitchCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

import org.ncbudd.daybook.R;

/**
 * Daybook: the settings of one agenda widget (WidgetOptions), shown when it
 * is placed and again from the launcher ("Settings" / the pencil on a
 * long press). Built in code: a handful of choices, in Daybook's colours.
 */
public class WidgetConfigActivity extends AppCompatActivity {
    private int widgetId = AppWidgetManager.INVALID_APPWIDGET_ID;
    private WidgetOptions start;

    private RadioGroup days;
    private SwitchCompat tasks;
    private SwitchCompat places;
    private RadioGroup look;
    private List<WidgetLook.Choice> lookChoices;
    private RadioGroup opacity;
    private RadioGroup add;
    private CheckBox allCalendars;
    private final List<CheckBox> calendarBoxes = new ArrayList<>();
    private final List<String> calendarIds = new ArrayList<>();
    private LinearLayout calendarList;
    /** Whether the calendars' boxes have been filled (they are read off the main thread). */
    private boolean calendarsListed;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        // Backed out of: the launcher does not place the widget (before Android 12) or keeps it as it was.
        setResult(Activity.RESULT_CANCELED);
        Bundle extras = getIntent().getExtras();
        if (extras != null) widgetId = extras.getInt(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish();
            return;
        }
        start = WidgetOptions.load(this, widgetId);
        setContentView(build());
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        boolean lightBars = getResources().getBoolean(R.bool.widget_light_bars);
        bars.setAppearanceLightStatusBars(lightBars);
        bars.setAppearanceLightNavigationBars(lightBars);
        // The calendars' names are in the vault: read off the main thread.
        new Thread(() -> {
            List<AgendaStore.Cal> cals = AgendaStore.readCalendars(getApplicationContext());
            runOnUiThread(() -> fillCalendars(cals));
        }).start();
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    private View build() {
        int text = getColor(R.color.widget_text);
        int weak = getColor(R.color.widget_text_weak);
        int accent = getColor(R.color.widget_accent);

        ScrollView scroll = new ScrollView(this);
        scroll.setClipToPadding(false);
        scroll.setBackgroundColor(getColor(R.color.widget_bg));
        ViewCompat.setOnApplyWindowInsetsListener(scroll, (v, windowInsets) -> {
            Insets insets = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            v.setPadding(insets.left, insets.top, insets.right, insets.bottom);
            return windowInsets;
        });
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(20), dp(20), dp(20), dp(24));
        scroll.addView(root, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView title = new TextView(this);
        title.setText(R.string.widget_settings_title);
        title.setTextColor(text);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
        title.setTypeface(Typeface.SERIF);
        root.addView(title);

        days = choices(root, "Days to show", new String[] {"Today", "3 days", "A week", "15 days"}, indexOf(WidgetOptions.DAY_CHOICES, start.days, 2), text, weak, accent);

        heading(root, "In the list", weak);
        tasks = toggle(root, "Tasks", start.tasks, text, accent);
        places = toggle(root, "Places, below the title", start.places, text, accent);

        heading(root, "Calendars", weak);
        allCalendars = new CheckBox(this);
        allCalendars.setText("All calendars shown in Daybook");
        allCalendars.setTextColor(text);
        allCalendars.setButtonTintList(ColorStateList.valueOf(accent));
        allCalendars.setChecked(start.calendars == null);
        allCalendars.setMinHeight(dp(48));
        allCalendars.setOnCheckedChangeListener((b, on) -> {
            for (CheckBox box : calendarBoxes) box.setEnabled(!on);
        });
        root.addView(allCalendars);
        calendarList = new LinearLayout(this);
        calendarList.setOrientation(LinearLayout.VERTICAL);
        calendarList.setPadding(dp(16), 0, 0, 0);
        root.addView(calendarList);

        lookChoices = WidgetLook.choices(Build.VERSION.SDK_INT);
        String[] lookLabels = new String[lookChoices.size()];
        for (int i = 0; i < lookChoices.size(); i++) lookLabels[i] = lookChoices.get(i).label;
        look = choices(root, "Look", lookLabels, WidgetLook.indexOf(lookChoices, start.look), text, weak, accent);
        opacity = choices(root, "Background", new String[] {"Solid", "85%", "60%", "35%", "None"}, indexOf(WidgetOptions.OPACITY_CHOICES, start.opacity, 0), text, weak, accent);
        add = choices(root, "The + button", new String[] {"New event", "New task", "Hidden"},
            WidgetOptions.ADD_TASK.equals(start.add) ? 1 : WidgetOptions.ADD_NONE.equals(start.add) ? 2 : 0, text, weak, accent);

        LinearLayout buttons = new LinearLayout(this);
        buttons.setGravity(Gravity.END);
        buttons.setPadding(0, dp(24), 0, 0);
        Button cancel = new Button(this, null, android.R.attr.borderlessButtonStyle);
        cancel.setText("Cancel");
        cancel.setAllCaps(false);
        cancel.setTextColor(accent);
        cancel.setOnClickListener(v -> finish());
        Button save = new Button(this, null, android.R.attr.borderlessButtonStyle);
        save.setText("Save");
        save.setAllCaps(false);
        save.setTextColor(getColor(R.color.widget_accent_contrast));
        GradientDrawable pill = new GradientDrawable();
        pill.setColor(accent);
        pill.setCornerRadius(dp(20));
        save.setBackground(pill);
        save.setPadding(dp(24), 0, dp(24), 0);
        save.setOnClickListener(v -> save());
        buttons.addView(cancel);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(40));
        lp.setMarginStart(dp(8));
        buttons.addView(save, lp);
        root.addView(buttons);
        return scroll;
    }

    private static int indexOf(int[] values, int value, int fallback) {
        for (int i = 0; i < values.length; i++) if (values[i] == value) return i;
        return fallback;
    }

    private void heading(LinearLayout root, String label, int color) {
        TextView h = new TextView(this);
        h.setText(label.toUpperCase(java.util.Locale.getDefault()));
        h.setTextColor(color);
        h.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        h.setLetterSpacing(0.08f);
        h.setTypeface(Typeface.DEFAULT_BOLD);
        h.setPadding(0, dp(20), 0, dp(4));
        root.addView(h);
    }

    private RadioGroup choices(LinearLayout root, String label, String[] options, int checked, int text, int weak, int accent) {
        heading(root, label, weak);
        RadioGroup group = new RadioGroup(this);
        group.setOrientation(RadioGroup.VERTICAL);
        for (int i = 0; i < options.length; i++) {
            RadioButton b = new RadioButton(this);
            b.setId(View.generateViewId());
            b.setText(options[i]);
            b.setTextColor(text);
            b.setButtonTintList(ColorStateList.valueOf(accent));
            b.setMinHeight(dp(44));
            group.addView(b);
            if (i == checked) b.setChecked(true);
        }
        root.addView(group);
        return group;
    }

    private SwitchCompat toggle(LinearLayout root, String label, boolean on, int text, int accent) {
        SwitchCompat s = new SwitchCompat(this);
        s.setText(label);
        s.setTextColor(text);
        s.setChecked(on);
        s.setMinHeight(dp(48));
        s.setThumbTintList(new ColorStateList(new int[][] {{android.R.attr.state_checked}, {}}, new int[] {accent, getColor(R.color.widget_text_weak)}));
        root.addView(s);
        return s;
    }

    private void fillCalendars(List<AgendaStore.Cal> cals) {
        if (isFinishing() || isDestroyed()) return;
        int text = getColor(R.color.widget_text);
        int accent = getColor(R.color.widget_accent);
        for (AgendaStore.Cal c : cals) {
            CheckBox box = new CheckBox(this);
            box.setText(c.name.isEmpty() ? "Calendar" : c.name);
            box.setTextColor(text);
            box.setButtonTintList(ColorStateList.valueOf(AgendaWidgetService.parseColor(c.color, accent)));
            box.setMinHeight(dp(44));
            box.setChecked(start.calendars == null || start.calendars.contains(c.id));
            box.setEnabled(!allCalendars.isChecked());
            calendarBoxes.add(box);
            calendarIds.add(c.id);
            calendarList.addView(box);
        }
        calendarsListed = !cals.isEmpty();
        if (cals.isEmpty()) {
            // Nothing to choose from (not read yet, or the vault could not be): the choice stays as it was.
            allCalendars.setEnabled(false);
            TextView hint = new TextView(this);
            hint.setText("Open Daybook once to choose calendars here.");
            hint.setTextColor(getColor(R.color.widget_text_weak));
            calendarList.addView(hint);
        }
    }

    private static int checkedIndex(RadioGroup group) {
        for (int i = 0; i < group.getChildCount(); i++) if (((CompoundButton) group.getChildAt(i)).isChecked()) return i;
        return 0;
    }

    private void save() {
        List<Boolean> ticked = new ArrayList<>();
        for (CheckBox box : calendarBoxes) ticked.add(box.isChecked());
        Set<String> chosen = WidgetOptions.chosenCalendars(allCalendars.isChecked(), calendarsListed, calendarIds, ticked, start.calendars);
        String[] adds = {WidgetOptions.ADD_EVENT, WidgetOptions.ADD_TASK, WidgetOptions.ADD_NONE};
        WidgetOptions options = new WidgetOptions(WidgetOptions.DAY_CHOICES[checkedIndex(days)], tasks.isChecked(), places.isChecked(), chosen,
            lookChoices.get(checkedIndex(look)).value, WidgetOptions.OPACITY_CHOICES[checkedIndex(opacity)], adds[checkedIndex(add)]);
        WidgetOptions.save(this, widgetId, options);
        AgendaWidgetProvider.refreshOne(this, widgetId);
        setResult(Activity.RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId));
        finish();
    }
}
