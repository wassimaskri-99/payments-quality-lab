package support;

import com.intuit.karate.RuntimeHook;
import com.intuit.karate.core.ScenarioRuntime;
import java.util.concurrent.Semaphore;

/**
 * Runs a scenario tagged @exclusive alone, and all the others in parallel.
 *
 * <p>Some scenarios change what every other one sees: the faults of the one WireMock, the event bus of the API.
 * Karate's @parallel=false only orders the scenarios of one feature, so another feature could still run next to them.
 * An exclusive scenario takes every permit, a normal one takes one. The semaphore is fair: an exclusive scenario
 * cannot wait for ever behind a flow of normal ones.
 */
public final class ExclusiveScenarios implements RuntimeHook {

    static final String TAG = "exclusive";
    private static final int ALL = 1_000; // more than any number of threads

    private final Semaphore permits = new Semaphore(ALL, true);

    void enter(boolean exclusive) {
        permits.acquireUninterruptibly(exclusive ? ALL : 1);
    }

    void leave(boolean exclusive) {
        permits.release(exclusive ? ALL : 1);
    }

    @Override
    public boolean beforeScenario(ScenarioRuntime scenario) {
        if (isTopLevel(scenario)) enter(isExclusive(scenario));
        return true;
    }

    @Override
    public void afterScenario(ScenarioRuntime scenario) {
        if (isTopLevel(scenario)) leave(isExclusive(scenario));
    }

    /** A feature called by a scenario runs inside the permits of its caller. */
    private static boolean isTopLevel(ScenarioRuntime scenario) {
        return scenario.caller.isNone();
    }

    private static boolean isExclusive(ScenarioRuntime scenario) {
        return scenario.tags.contains(TAG);
    }
}
