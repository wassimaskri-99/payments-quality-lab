package payments;

import com.intuit.karate.Results;
import com.intuit.karate.Runner;
import java.io.IOException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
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
 *       Default "~@resilience;~@kafka;~@outage": what needs no WireMock, no broker and no PostgreSQL to cut. Examples: "@smoke",
 *       "@resilience", "@kafka", "~@ignore" (everything).</li>
 *   <li>-Dpersistence: memory or postgres, how the API stores its data. Selects the scenarios of that mode while
 *       Kafka is down. Also says that the API was started with TEST_HOOKS=1: empty (a deployed environment), the
 *       scenarios that need its hooks (@kafka-down, @test-hooks) are not run.</li>
 *   <li>-DmangopayUrl: the mock of Mangopay that remembers (mocks/mangopay), behind the API. Empty: the scenarios that
 *       need a payment really paid and refunded there (@remembering-mangopay) are not run.</li>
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
        List<String> tags = new ArrayList<>(Arrays.asList(property("tags", "~@resilience;~@kafka;~@outage").split(";")));
        String persistence = property("persistence", "");
        // memory and postgres do not give the same answers while Kafka is down
        tags.add(persistence.isEmpty() ? "~@kafka-down" : "~@kafka-down-not-" + persistence);
        if (persistence.isEmpty()) tags.add("~@test-hooks");
        if (property("databaseSwitchUrl", "").isEmpty()) tags.add("~@outage");
        if (property("mangopayUrl", "").isEmpty()) tags.add("~@remembering-mangopay");
        return tags;
    }

    /** Karate keeps the arguments of every call in these files, without its masking: passwords and session tokens. */
    private static void deleteUnmaskedResults(Path reports) throws IOException {
        try (DirectoryStream<Path> files = Files.newDirectoryStream(reports, "*.karate-json.txt")) {
            for (Path file : files) Files.delete(file);
        }
    }

    @Test
    void suite() throws IOException {
        String reportDir = property("reportDir", "target/karate-reports");
        List<String> tags = tags();
        ContractConformance conformance = ContractConformance.start(
                property("contractsDir", "../../contracts"), property("baseUrl", ""), property("ledgerUrl", ""));
        int threads = Integer.parseInt(property("threads", "4"));
        Results results = Runner.path("classpath:payments", "classpath:resilience", "classpath:events", "classpath:outage")
                .tags(tags)
                .hook(new ExclusiveScenarios())
                .hook(conformance)
                .reportDir(reportDir)
                .outputJunitXml(true)
                .outputCucumberJson(true)
                .parallel(threads);
        deleteUnmaskedResults(Path.of(reportDir));
        conformance.writeTo(Path.of(reportDir, "contract-answers.json"));
        System.out.println(conformance.report());
        assertTrue(results.getScenariosTotal() > 0, "no scenario selected by tags " + tags);
        assertEquals(0, results.getFailCount(), results.getErrorMessages());
        assertEquals(List.of(), conformance.violations(), "answers the contract does not declare");
    }
}
