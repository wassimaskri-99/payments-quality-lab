package payments;

import com.intuit.karate.http.HttpLogModifier;
import java.util.regex.Pattern;

/**
 * Masks emails in what Karate logs and writes to its HTML report. The reports are CI artifacts:
 * an email is personal data (docs/data/personal-data.md), even a fake one built by a test.
 */
public final class MaskingLogModifier implements HttpLogModifier {

    public static final MaskingLogModifier INSTANCE = new MaskingLogModifier();

    private static final Pattern EMAIL = Pattern.compile("[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\\.[A-Za-z]{2,})");

    private MaskingLogModifier() {}

    static String mask(String text) {
        return text == null ? null : EMAIL.matcher(text).replaceAll("***@$1");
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
        return value;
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
