@resilience @exclusive
Feature: Resilience — every route that creates something at Mangopay answers cleanly when Mangopay does not

  # POST /users has its own feature (provider-faults.feature). Here: signing up, and starting a payment.

  Background:
    * if (!wiremockUrl) karate.fail('@resilience needs -DwiremockUrl: use npm run test:karate:resilience')
    * url baseUrl
    * callonce read('classpath:common/setup.feature')
    * call read('classpath:common/wiremock.feature@reset')
    * def me = callonce read('classpath:common/session.feature')
    * def payment = { payerId: '#(me.user.id)', amount: { value: 2500, currency: 'EUR' }, returnUrl: 'http://localhost:5173/retour' }
    * def payins = '/v2.01/[^/]+/payins/card/web'
    * def users = '/v2.01/[^/]+/sca/users/natural'
    * def send = function(path, body, key){ return karate.call('classpath:common/send-as.feature', { verb: 'post', path: path, cookie: me.cookie, body: body, key: key }) }

  Scenario Outline: POST <path>, Mangopay always 503 — 502, and the same key works once it is back
    * def body = <body>
    * def key = data.key()
    * call read('classpath:common/wiremock.feature@always') { status: 503, onPath: '#(<at>)' }
    * def res = send('<path>', body, key)
    * match res.responseStatus == 502
    * match res.response == contract.schema('Error')
    * match res.response.code == 'PROVIDER_UNAVAILABLE'
    * call read('classpath:common/wiremock.feature@reset')
    * match send('<path>', body, key).responseStatus == 201

    Examples:
      | path      | at     | body           |
      | /accounts | users  | data.account() |
      | /payins   | payins | payment        |

  Scenario Outline: POST <path>, Mangopay slower than the timeout — 504, never hanging
    * def body = <body>
    * call read('classpath:common/wiremock.feature@slow') { ms: '#(providerTimeoutMs * 2)', onPath: '#(<at>)' }
    * def res = send('<path>', body, data.key())
    * match res.responseStatus == 504
    * match res.response == contract.schema('Error')
    * match res.response.code == 'PROVIDER_TIMEOUT'

    Examples:
      | path      | at     | body           |
      | /accounts | users  | data.account() |
      | /payins   | payins | payment        |

  Scenario: a double click on "pay" while Mangopay is slow — the second call gets 409 + Retry-After, no second payment
    * call read('classpath:common/wiremock.feature@slow') { ms: '#(providerTimeoutMs * 2)', onPath: '#(payins)' }
    * def results = concurrent.post(baseUrl + '/payins', { 'Idempotency-Key': data.key(), Cookie: me.cookie }, payment, 2)
    * match results[*].status contains only [504, 409]
    * def second = karate.filter(results, function(r){ return r.status == 409 })
    * match second[0].body == contract.schema('Error')
    * match second[0].body.code == 'IDEMPOTENCY_REQUEST_IN_PROGRESS'
    * match second[0].headers['retry-after'] == '#regex [1-9][0-9]*'

  Scenario: a notification whose payment Mangopay is too slow to confirm — 504, and it is accepted later
    * def started = call read('classpath:common/create-payin.feature')
    * def payin = started.payin
    * def notify = function(){ return karate.call('classpath:common/notify.feature', { type: 'PAYIN_NORMAL_SUCCEEDED', resourceId: payin.providerPayinId, date: '1766000090' }) }
    * def onPayin = { method: 'GET', urlPathPattern: '#("/v2.01/[^/]+/payins/" + payin.providerPayinId)' }
    * call read('classpath:common/wiremock.feature@post') { mapping: { priority: 1, request: '#(onPayin)', response: { status: 200, fixedDelayMilliseconds: '#(providerTimeoutMs * 2)' } } }
    * def res = notify()
    * match res.responseStatus == 504
    * match res.response == contract.schema('Error')
    * match res.response.code == 'PROVIDER_TIMEOUT'
    * call read('classpath:common/wiremock.feature@reset')
    * call read('classpath:common/wiremock.feature@payinIs') { payin: '#(payin)', status: 'SUCCEEDED' }
    * match notify().response == { status: 'published' }
