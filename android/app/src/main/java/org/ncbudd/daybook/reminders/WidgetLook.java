package org.ncbudd.daybook.reminders;

import android.content.Context;
import android.os.Build;
import android.widget.RemoteViews;

import androidx.annotation.ColorInt;
import androidx.annotation.ColorRes;
import androidx.annotation.DrawableRes;
import androidx.annotation.RequiresApi;

import java.util.ArrayList;
import java.util.List;

import org.ncbudd.daybook.R;

/**
 * Daybook: the colours of a widget set to Light, Dark or Phone colors
 * (WidgetOptions.look). Light and Dark keep fixed colours whatever the
 * system's mode; Phone colors (Android 12+) hands colour and drawable
 * resources to RemoteViews so the launcher resolves the system's dynamic
 * palette at draw time as light/dark mode or the wallpaper changes. A widget
 * that follows the system (or Phone colors on an older system) draws with the
 * layout's default resources (values-night), so {@link #of} returns null.
 */
final class WidgetLook {
    /** One choice of look for the settings screen: saved option value and shown label. */
    static final class Choice {
        final String value;
        final String label;

        Choice(String value, String label) {
            this.value = value;
            this.label = label;
        }
    }

    final boolean dynamic;
    @ColorInt final int text;
    @ColorInt final int textWeak;
    @ColorInt final int accent;
    @ColorInt final int accentContrast;
    @ColorInt final int danger;
    @ColorRes final int textRes;
    @ColorRes final int textWeakRes;
    @ColorRes final int accentRes;
    @ColorRes final int accentContrastRes;
    @ColorRes final int dangerRes;
    @DrawableRes final int background;
    @DrawableRes final int header;
    @DrawableRes final int addBackground;

    private WidgetLook(@ColorInt int text, @ColorInt int textWeak, @ColorInt int accent, @ColorInt int accentContrast, @ColorInt int danger,
                       @DrawableRes int background, @DrawableRes int header, @DrawableRes int addBackground) {
        this.dynamic = false;
        this.text = text;
        this.textWeak = textWeak;
        this.accent = accent;
        this.accentContrast = accentContrast;
        this.danger = danger;
        this.textRes = 0;
        this.textWeakRes = 0;
        this.accentRes = 0;
        this.accentContrastRes = 0;
        this.dangerRes = 0;
        this.background = background;
        this.header = header;
        this.addBackground = addBackground;
    }

    private WidgetLook(boolean dynamic, @ColorRes int textRes, @ColorRes int textWeakRes, @ColorRes int accentRes,
                       @ColorRes int accentContrastRes, @ColorRes int dangerRes,
                       @DrawableRes int background, @DrawableRes int header, @DrawableRes int addBackground) {
        this.dynamic = dynamic;
        this.text = 0;
        this.textWeak = 0;
        this.accent = 0;
        this.accentContrast = 0;
        this.danger = 0;
        this.textRes = textRes;
        this.textWeakRes = textWeakRes;
        this.accentRes = accentRes;
        this.accentContrastRes = accentContrastRes;
        this.dangerRes = dangerRes;
        this.background = background;
        this.header = header;
        this.addBackground = addBackground;
    }

    static boolean supportsPhoneColors() {
        return supportsPhoneColors(Build.VERSION.SDK_INT);
    }

    static boolean supportsPhoneColors(int sdk) {
        return sdk >= Build.VERSION_CODES.S;
    }

    /** The looks offered by the settings screen on {@code sdk}: Phone colors only from Android 12 (SDK 31) on. */
    static List<Choice> choices(int sdk) {
        List<Choice> out = new ArrayList<>();
        out.add(new Choice(WidgetOptions.LOOK_SYSTEM, "Light or dark, like the phone"));
        out.add(new Choice(WidgetOptions.LOOK_LIGHT, "Light"));
        out.add(new Choice(WidgetOptions.LOOK_DARK, "Dark"));
        if (supportsPhoneColors(sdk)) out.add(new Choice(WidgetOptions.LOOK_PHONE, "Phone colors"));
        return out;
    }

    /** Position of {@code look} in {@code choices}, or 0 (system) when not offered on this SDK. */
    static int indexOf(List<Choice> choices, String look) {
        for (int i = 0; i < choices.size(); i++) if (choices.get(i).value.equals(look)) return i;
        return 0;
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
        if (WidgetOptions.LOOK_PHONE.equals(options.look) && supportsPhoneColors()) {
            return new WidgetLook(true, R.color.widget_phone_text, R.color.widget_phone_text_weak, R.color.widget_phone_accent,
                R.color.widget_phone_accent_contrast, R.color.widget_phone_danger,
                R.drawable.widget_background_phone, R.drawable.widget_header_background_phone, R.drawable.widget_add_background_phone);
        }
        return null;
    }

    void setTextColor(RemoteViews v, int viewId, @ColorInt int fixed, @ColorRes int res) {
        if (dynamic) setColor(v, viewId, "setTextColor", res);
        else v.setTextColor(viewId, fixed);
    }

    void setColorFilter(RemoteViews v, int viewId, @ColorInt int fixed, @ColorRes int res) {
        if (dynamic) setColor(v, viewId, "setColorFilter", res);
        else v.setInt(viewId, "setColorFilter", fixed);
    }

    /** SDK-gated wrapper around RemoteViews.setColor (API 31) so the launcher resolves the resource at draw time. */
    static void setColor(RemoteViews v, int viewId, String method, @ColorRes int colorRes) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setColorV31(v, viewId, method, colorRes);
    }

    @RequiresApi(Build.VERSION_CODES.S)
    private static void setColorV31(RemoteViews v, int viewId, String method, @ColorRes int colorRes) {
        v.setColor(viewId, method, colorRes);
    }
}
