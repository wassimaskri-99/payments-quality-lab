@ignore
Feature: Reusable steps — fault injection on the Mangopay "create natural user" endpoint, or on another POST (optional: onPath) (WireMock admin API)

  # WireMock proxies everything to Prism (priority 10). A fault is a priority 1 stub on the users endpoint.
  # Same helpers as tests/support/wiremock.ts, so Playwright and Karate inject the same faults.
  Background:
    * url wiremockUrl
    * def usersPath = '/v2.01/[^/]+/sca/users/natural'
    # body of an error as documented by Mangopay (docs.mangopay.com/api-reference/overview/rate-limiting)
    * def failure =
      """
      function(status) {
        var type = status == 429 ? 'rate_limit' : status >= 500 ? 'internal_server_error' : 'param_error';
        var message = status == 429 ? 'Rate limit exceeded. Please contact support for more assistance' : 'Simulated error';
        return { status: status, headers: { 'Content-Type': 'application/json' },
          jsonBody: { Message: message, Type: type, Id: java.util.UUID.randomUUID() + '', Date: java.lang.System.currentTimeMillis() / 1000, errors: null } };
      }
      """
    * def onUsers = { method: 'POST', urlPathPattern: '#(karate.get("onPath", usersPath))' }

  @reset
  Scenario: back to a healthy Mangopay, request log and scenarios cleared
    Given path '__admin', 'mappings', 'reset'
    And request {}
    When method post
    Then status 200
    Given path '__admin', 'requests'
    When method delete
    Then status 200
    Given path '__admin', 'scenarios', 'reset'
    And request {}
    When method post
    Then status 200
    # mappings/reset also drops the proxy-all route: put "pass through to Prism" back
    Given path '__admin', 'mappings'
    And request { priority: 10, request: { urlPattern: '.*' }, response: { proxyBaseUrl: '#(prismUrl)' } }
    When method post
    Then status 201

  @post
  Scenario: add one stub (argument: mapping)
    Given path '__admin', 'mappings'
    And request mapping
    When method post
    Then status 201

  @always
  Scenario: every call answers with an HTTP status (argument: status)
    * call read('classpath:common/wiremock.feature@post') { mapping: { priority: 1, request: '#(onUsers)', response: '#(failure(status))' } }

  @alwaysAnswers
  Scenario: every call answers 200 with this text, JSON or not (argument: text)
    * call read('classpath:common/wiremock.feature@post') { mapping: { priority: 1, request: '#(onUsers)', response: { status: 200, headers: { 'Content-Type': 'application/json' }, body: '#(text)' } } }

  @failThenRecover
  Scenario: the first n calls fail with a status, then calls reach Prism (arguments: n, status; optional: retryAfter)
    * def retryAfter = karate.get('retryAfter', null)
    * def build =
      """
      function() {
        var out = [];
        var failed = failure(status);
        if (retryAfter) failed.headers['Retry-After'] = retryAfter;
        for (var i = 0; i < n; i++) {
          out.push({ priority: 1, scenarioName: 'flaky-provider', requiredScenarioState: i == 0 ? 'Started' : 'failed-' + i,
            newScenarioState: 'failed-' + (i + 1), request: onUsers, response: failed });
        }
        out.push({ priority: 1, scenarioName: 'flaky-provider', requiredScenarioState: 'failed-' + n, request: onUsers,
          response: { proxyBaseUrl: prismUrl } });
        return out;
      }
      """
    * karate.forEach(build(), function(m){ karate.call('classpath:common/wiremock.feature@post', { mapping: m }) })

  @slow
  Scenario: every call answers after a delay (argument: ms)
    * call read('classpath:common/wiremock.feature@post') { mapping: { priority: 1, request: '#(onUsers)', response: { proxyBaseUrl: '#(prismUrl)', fixedDelayMilliseconds: '#(ms)' } } }

  @processedOnce
  Scenario: Mangopay creates the user, answers after ms; the same key then gets 409 and its answer is at /responses/{key} (arguments: ms, user)
    * def step = function(state, response){ karate.call('classpath:common/wiremock.feature@post', { mapping: { priority: 1, scenarioName: 'processed-once', requiredScenarioState: state, newScenarioState: 'processed', request: onUsers, response: response } }) }
    * step('Started', { status: 200, headers: { 'Content-Type': 'application/json' }, jsonBody: user, fixedDelayMilliseconds: ms })
    * step('processed', { status: 409 })
    * def original = { status: 200, headers: { 'Content-Type': 'application/json' }, jsonBody: { StatusCode: '200', Resource: '#(user)' } }
    * call read('classpath:common/wiremock.feature@post') { mapping: { priority: 1, request: { method: 'GET', urlPathPattern: '/v2.01/[^/]+/responses/[^/]+' }, response: '#(original)' } }

  @payinIs
  Scenario: Mangopay now says this of a pay-in (arguments: payin, status; optional: resultCode)
    * def answer = { Id: '#(payin.providerPayinId)', Status: '#(status)', ResultCode: '#(karate.get("resultCode", null))', DebitedFunds: { Currency: '#(payin.amount.currency)', Amount: '#(payin.amount.value)' } }
    * def onPayin = { method: 'GET', urlPathPattern: '#("/v2.01/[^/]+/payins/" + payin.providerPayinId)' }
    * call read('classpath:common/wiremock.feature@post') { mapping: { priority: 1, request: '#(onPayin)', response: { status: 200, headers: { 'Content-Type': 'application/json' }, jsonBody: '#(answer)' } } }

  @connectionReset
  Scenario: the connection is dropped without any HTTP answer
    * call read('classpath:common/wiremock.feature@post') { mapping: { priority: 1, request: '#(onUsers)', response: { fault: 'CONNECTION_RESET_BY_PEER' } } }

  @userCalls
  Scenario: calls that reached Mangopay, returned as `calls` (headers only) and their distinct Idempotency-Keys as `keys`
    Given path '__admin', 'requests', 'find'
    And request onUsers
    When method post
    Then status 200
    # the bodies carry the payer's email: only the headers are kept, so a failure message shows no personal data
    * def calls = karate.map(response.requests, function(r){ return { headers: r.headers } })
    * def keys = karate.distinct(karate.map(calls, function(c){ return c.headers['Idempotency-Key'] }))
