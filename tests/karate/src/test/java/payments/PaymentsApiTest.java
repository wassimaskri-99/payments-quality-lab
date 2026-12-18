package payments;

import com.intuit.karate.Results;
import com.intuit.karate.Runner;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** Runs every .feature under payments/ and fails the build if one scenario fails. */
class PaymentsApiTest {

    @Test
    void allFeatures() {
        // memory and postgres do not give the same answers while Kafka is down; unknown = not run
        String persistence = System.getProperty("persistence", "");
        String tag = persistence.isEmpty() ? "~@kafka-down" : "~@kafka-down-not-" + persistence;
        Results results = Runner.path("classpath:payments")
                .tags(tag)
                .outputJunitXml(true)
                .parallel(1);
        assertEquals(0, results.getFailCount(), results.getErrorMessages());
    }
}
