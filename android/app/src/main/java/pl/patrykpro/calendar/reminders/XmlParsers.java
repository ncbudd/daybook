package pl.patrykpro.calendar.reminders;

import android.util.Xml;

import org.xmlpull.v1.XmlPullParser;

/**
 * Daybook: the pull parser for multistatus answers. On Android it is the
 * platform's ({@link Xml#newPullParser}); in JVM unit tests, where that is a
 * stub, the same kXML parser from the test classpath, so that the parsing
 * code can be tested as it runs on the phone.
 */
final class XmlParsers {
    private XmlParsers() {}

    static XmlPullParser newParser() {
        try {
            XmlPullParser p = Xml.newPullParser();
            if (p != null) return p;
        } catch (RuntimeException stub) {
            // Not on Android: a unit test.
        }
        try {
            return (XmlPullParser) Class.forName("org.kxml2.io.KXmlParser").getDeclaredConstructor().newInstance();
        } catch (ReflectiveOperationException | ClassCastException e) {
            throw new IllegalStateException("No XML parser");
        }
    }
}
