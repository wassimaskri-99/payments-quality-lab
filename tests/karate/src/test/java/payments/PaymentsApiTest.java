package payments;

import com.intuit.karate.Results;
import com.intuit.karate.Runner;
import java.util.Arrays;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Runs the whole Karate suite (payments, resilience, events) and fails the build if one scenario fails.
 *
 * <ul>
 *   <li>-Dtags: Karate tag expressions separated by ";" (AND), "," inside one expression (OR).
 *       Default "~@resilience;~@kafka": what needs no WireMock and no broker. Examples: "@smoke",
 *       "@resilience", "@kafka", "~@ignore" (everything).</li>
 *   <li>-Dthreads: scenarios run in parallel (default 4); @parallel=false features stay sequential, and a
 *       selection of @resilience runs on one thread (WireMock is shared).</li>
 * </ul>
 */
class PaymentsApiTest {

    private static String property(String name, String fallback) {
        String value = System.getProperty(name);
        return value == null || value.isBlank() || value.startsWith("${") ? fallback : value;
    }

    @Test
    void suite() {
        String[] tags = property("tags", "~@resilience;~@kafka").split(";");
        int threads = Integer.parseInt(property("threads", "4"));
        if (Arrays.stream(tags).anyMatch(tag -> tag.contains("@resilience") && !tag.contains("~@resilience"))) {
            // the faults live in one WireMock shared by every feature: @parallel=false only orders the scenarios
            // of one feature, so two resilience features would still see each other's faults and calls
            threads = 1;
        }
        Results results = Runner.path("classpath:payments", "classpath:resilience", "classpath:events")
                .tags(Arrays.asList(tags))
                .outputJunitXml(true)
                .outputCucumberJson(true)
                .parallel(threads);
        assertTrue(results.getScenariosTotal() > 0, "no scenario selected by tags " + Arrays.toString(tags));
        assertEquals(0, results.getFailCount(), results.getErrorMessages());
    }
}
