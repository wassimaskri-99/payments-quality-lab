package support;

import com.intuit.karate.http.HttpLogModifier;
import java.util.regex.Pattern;

/**
 * Masks emails, passwords and session tokens in what Karate logs and writes to its HTML report. The reports are CI
 * artifacts: an email is personal data (docs/data/personal-data.md), even a fake one built by a test, and a token opens
 * the session of a deployed environment until it expires.
 */
public final class MaskingLogModifier implements HttpLogModifier {

    public static final MaskingLogModifier INSTANCE = new MaskingLogModifier();

    private static final Pattern EMAIL = Pattern.compile("[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\\.[A-Za-z]{2,})");

    private static final Pattern PASSWORD = Pattern.compile("(\"password\"\\s*:\\s*)\"(?:[^\"\\\\]|\\\\.)*\"");
    private static final Pattern TOKEN = Pattern.compile("session=[A-Za-z0-9_-]+");

    private MaskingLogModifier() {}

    static String mask(String text) {
        if (text == null) return null;
        String withoutEmail = EMAIL.matcher(text).replaceAll("***@$1");
        return PASSWORD.matcher(withoutEmail).replaceAll("$1\"***\"");
    }

    @Override
    public boolean enableForUri(String uri) {
        return true;
    }

    @Override
    public String uri(String uri) {
        return uri;
    }

    @Override
    public String header(String header, String value) {
        return value == null ? null : TOKEN.matcher(value).replaceAll("session=***");
    }

    @Override
    public String request(String uri, String request) {
        return mask(request);
    }

    @Override
    public String response(String uri, String response) {
        return mask(response);
    }
}
