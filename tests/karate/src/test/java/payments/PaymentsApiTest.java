package payments;

import com.intuit.karate.Results;
import com.intuit.karate.Runner;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** Runs every .feature under payments/ and fails the build if one scenario fails. */
class PaymentsApiTest {

    @Test
    void allFeatures() {
        Results results = Runner.path("classpath:payments")
                .outputJunitXml(true)
                .parallel(1);
        assertEquals(0, results.getFailCount(), results.getErrorMessages());
    }
}
