package pl.patrykpro.calendar.reminders;

import android.content.Context;

import pl.patrykpro.calendar.R;

/**
 * Daybook: the colours of a widget set to Light or Dark (WidgetOptions.look),
 * whatever the system's mode. A widget that follows the system draws with the
 * resources (values-night), which the launcher picks as the mode changes, so
 * it has none of these: {@link #of} returns null.
 */
final class WidgetLook {
    final int text;
    final int textWeak;
    final int accent;
    final int accentContrast;
    final int danger;
    final int background;
    final int header;
    final int addBackground;

    private WidgetLook(int text, int textWeak, int accent, int accentContrast, int danger, int background, int header, int addBackground) {
        this.text = text;
        this.textWeak = textWeak;
        this.accent = accent;
        this.accentContrast = accentContrast;
        this.danger = danger;
        this.background = background;
        this.header = header;
        this.addBackground = addBackground;
    }

    static WidgetLook of(Context context, WidgetOptions options) {
        if (WidgetOptions.LOOK_LIGHT.equals(options.look)) {
            return new WidgetLook(context.getColor(R.color.widget_light_text), context.getColor(R.color.widget_light_text_weak), context.getColor(R.color.widget_light_accent),
                context.getColor(R.color.widget_light_accent_contrast), context.getColor(R.color.widget_light_danger),
                R.drawable.widget_background_light, R.drawable.widget_header_background_light, R.drawable.widget_add_background_light);
        }
        if (WidgetOptions.LOOK_DARK.equals(options.look)) {
            return new WidgetLook(context.getColor(R.color.widget_dark_text), context.getColor(R.color.widget_dark_text_weak), context.getColor(R.color.widget_dark_accent),
                context.getColor(R.color.widget_dark_accent_contrast), context.getColor(R.color.widget_dark_danger),
                R.drawable.widget_background_dark, R.drawable.widget_header_background_dark, R.drawable.widget_add_background_dark);
        }
        return null;
    }
}
