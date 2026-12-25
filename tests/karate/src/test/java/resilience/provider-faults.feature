@resilience @exclusive
Feature: Resilience — Mangopay down, slow, refusing or rate limiting (faults injected with WireMock)

  # Needs the API started with MANGOPAY_BASE_URL = WireMock, PROVIDER_MAX_ATTEMPTS = providerMaxAttempts and
  # PROVIDER_TIMEOUT_MS = providerTimeoutMs, and -DwiremockUrl. @exclusive: the faults are global to WireMock.

  Background:
    * if (!wiremockUrl) karate.fail('@resilience needs -DwiremockUrl: use npm run test:karate:resilience')
    * url baseUrl
    * callonce read('classpath:common/setup.feature')
    * call read('classpath:common/wiremock.feature@reset')
    * def createPayer =
      """
      function(key, payer) {
        return karate.call('classpath:common/post-payer.feature', { key: key || data.key(), payer: payer || data.payer() });
      }
      """
    * def callsToMangopay = function(){ return karate.call('classpath:common/wiremock.feature@userCalls') }

  Scenario: 2 x 503 then OK — the API retries with the same key and the client sees a normal 201
    * call read('classpath:common/wiremock.feature@failThenRecover') { n: 2, status: 503 }
    * def res = createPayer()
    * match res.responseStatus == 201
    * match res.response == contract.schema('User')
    * def mangopay = callsToMangopay()
    * match mangopay.calls == '#[3]'
    * match mangopay.keys == '#[1]'

  Scenario: Mangopay always 503 — every attempt used, then a clean 502 PROVIDER_UNAVAILABLE
    * call read('classpath:common/wiremock.feature@always') { status: 503 }
    * def res = createPayer()
    * match res.responseStatus == 502
    * match res.response == contract.schema('Error')
    * match res.response.code == 'PROVIDER_UNAVAILABLE'
    * match data.headerOf(res, 'Provider-Attempts') == providerMaxAttempts + ''
    * assert callsToMangopay().calls.length == providerMaxAttempts

  Scenario: Mangopay 400 — the request is wrong, no retry, 502 PROVIDER_REJECTED
    * call read('classpath:common/wiremock.feature@always') { status: 400 }
    * def res = createPayer()
    * match res.responseStatus == 502
    * match res.response.code == 'PROVIDER_REJECTED'
    * match callsToMangopay().calls == '#[1]'

  Scenario: Mangopay 429 (rate limit) is retried like a 5xx
    * call read('classpath:common/wiremock.feature@failThenRecover') { n: 1, status: 429 }
    * def res = createPayer()
    * match res.responseStatus == 201
    * match callsToMangopay().calls == '#[2]'

  Scenario: Mangopay 429 with Retry-After — the wait it asks for is respected
    * call read('classpath:common/wiremock.feature@failThenRecover') { n: 1, status: 429, retryAfter: '1' }
    * def started = java.lang.System.currentTimeMillis()
    * def res = createPayer()
    * def elapsed = java.lang.System.currentTimeMillis() - started
    * match res.responseStatus == 201
    * match callsToMangopay().calls == '#[2]'
    * assert elapsed >= 990

  Scenario: Mangopay 401 (token expired) — a new token and one replay with the same key, the client sees a normal 201
    * call read('classpath:common/wiremock.feature@failThenRecover') { n: 1, status: 401 }
    * def res = createPayer()
    * match res.responseStatus == 201
    * def mangopay = callsToMangopay()
    * match mangopay.calls == '#[2]'
    * match mangopay.keys == '#[1]'

  Scenario: Mangopay 401 again with a new token — 502 PROVIDER_REJECTED after 2 calls
    * call read('classpath:common/wiremock.feature@always') { status: 401 }
    * def res = createPayer()
    * match res.responseStatus == 502
    * match res.response.code == 'PROVIDER_REJECTED'
    * match data.headerOf(res, 'Provider-Attempts') == '2'
    * match callsToMangopay().calls == '#[2]'

  Scenario Outline: Mangopay 200 with <label> — 502 PROVIDER_UNAVAILABLE, never 500, and the same key works later
    * def key = data.key()
    * def payer = data.payer()
    * call read('classpath:common/wiremock.feature@alwaysAnswers') { text: '<text>' }
    * def res = createPayer(key, payer)
    * match res.responseStatus == 502
    * match res.response == contract.schema('Error')
    * match res.response.code == 'PROVIDER_UNAVAILABLE'
    * call read('classpath:common/wiremock.feature@reset')
    * match createPayer(key, payer).responseStatus == 201

    Examples:
      | label        | text    |
      | invalid JSON | {"Id":" |
      | no Id        | {}      |

  Scenario: Mangopay slower than the timeout — 504 PROVIDER_TIMEOUT after every attempt, never hanging
    * call read('classpath:common/wiremock.feature@slow') { ms: '#(providerTimeoutMs * 2)' }
    * def started = java.lang.System.currentTimeMillis()
    * def res = createPayer()
    * def elapsed = java.lang.System.currentTimeMillis() - started
    * match res.responseStatus == 504
    * match res.response.code == 'PROVIDER_TIMEOUT'
    * match data.headerOf(res, 'Provider-Attempts') == providerMaxAttempts + ''
    # every attempt times out, plus the backoffs: bounded, far from the 10 s read timeout of this suite
    * assert elapsed < providerMaxAttempts * providerTimeoutMs + 3000

  Scenario: connection reset — retried, then 502 PROVIDER_UNAVAILABLE
    * call read('classpath:common/wiremock.feature@connectionReset')
    * def res = createPayer()
    * match res.responseStatus == 502
    * match res.response.code == 'PROVIDER_UNAVAILABLE'
    * assert callsToMangopay().calls.length == providerMaxAttempts

  Scenario: a failed call is not cached — the same key works once Mangopay is back
    * def key = data.key()
    * def payer = data.payer()
    * call read('classpath:common/wiremock.feature@always') { status: 503 }
    * match createPayer(key, payer).responseStatus == 502
    * call read('classpath:common/wiremock.feature@reset')
    * def retry = createPayer(key, payer)
    * match retry.responseStatus == 201
    * match data.headerOf(retry, 'Idempotent-Replayed') == 'false'
