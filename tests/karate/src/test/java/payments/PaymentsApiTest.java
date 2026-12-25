package payments;

import com.intuit.karate.Results;
import com.intuit.karate.Runner;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.Test;
import support.ContractConformance;
import support.ExclusiveScenarios;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Runs the whole Karate suite (payments, resilience, events) and fails the build if one scenario fails, or if the
 * API gave an answer its OpenAPI contract does not declare.
 *
 * <ul>
 *   <li>-Dtags: Karate tag expressions separated by ";" (AND), "," inside one expression (OR).
 *       Default "~@resilience;~@kafka": what needs no WireMock and no broker. Examples: "@smoke",
 *       "@resilience", "@kafka", "~@ignore" (everything).</li>
 *   <li>-Dpersistence: memory or postgres, how the API stores its data. Selects the scenarios of that mode while
 *       Kafka is down (API started with TEST_HOOKS=1). Empty: those scenarios are not run.</li>
 *   <li>-Dthreads: scenarios run in parallel (default 4), except the ones tagged @exclusive.</li>
 *   <li>-DreportDir: where the HTML report goes (default target/karate-reports).</li>
 * </ul>
 */
class PaymentsApiTest {

    private static String property(String name, String fallback) {
        String value = System.getProperty(name);
        return value == null || value.isBlank() || value.startsWith("${") ? fallback : value;
    }

    private static List<String> tags() {
        List<String> tags = new ArrayList<>(Arrays.asList(property("tags", "~@resilience;~@kafka").split(";")));
        String persistence = property("persistence", "");
        // memory and postgres do not give the same answers while Kafka is down
        tags.add(persistence.isEmpty() ? "~@kafka-down" : "~@kafka-down-not-" + persistence);
        return tags;
    }

    @Test
    void suite() {
        List<String> tags = tags();
        ContractConformance conformance = ContractConformance.start(
                property("contractsDir", "../../contracts"), property("baseUrl", ""), property("ledgerUrl", ""));
        int threads = Integer.parseInt(property("threads", "4"));
        Results results = Runner.path("classpath:payments", "classpath:resilience", "classpath:events")
                .tags(tags)
                .hook(new ExclusiveScenarios())
                .hook(conformance)
                .reportDir(property("reportDir", "target/karate-reports"))
                .outputJunitXml(true)
                .outputCucumberJson(true)
                .parallel(threads);
        System.out.println(conformance.report());
        assertTrue(results.getScenariosTotal() > 0, "no scenario selected by tags " + tags);
        assertEquals(0, results.getFailCount(), results.getErrorMessages());
        assertEquals(List.of(), conformance.violations(), "answers the contract does not declare");
    }
}
