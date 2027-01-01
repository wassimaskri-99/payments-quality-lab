package support;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

@Timeout(10)
class ExclusiveScenariosTest {

    private final ExclusiveScenarios scenarios = new ExclusiveScenarios();

    /** Enters on another thread; the latch opens once it is in. */
    private CountDownLatch entering(boolean exclusive) {
        CountDownLatch entered = new CountDownLatch(1);
        Thread thread = new Thread(() -> {
            scenarios.enter(exclusive);
            entered.countDown();
        });
        thread.setDaemon(true);
        thread.start();
        return entered;
    }

    @Test
    void normalScenariosRunTogether() throws InterruptedException {
        scenarios.enter(false);
        assertTrue(entering(false).await(5, TimeUnit.SECONDS));
    }

    @Test
    void anExclusiveScenarioWaitsForTheOthersAndKeepsThemOut() throws InterruptedException {
        scenarios.enter(false);
        CountDownLatch exclusive = entering(true);
        assertFalse(exclusive.await(100, TimeUnit.MILLISECONDS), "started next to a running scenario");
        scenarios.leave(false);
        assertTrue(exclusive.await(5, TimeUnit.SECONDS));
        CountDownLatch normal = entering(false);
        assertFalse(normal.await(100, TimeUnit.MILLISECONDS), "started next to an exclusive scenario");
        scenarios.leave(true);
        assertTrue(normal.await(5, TimeUnit.SECONDS));
    }
}
