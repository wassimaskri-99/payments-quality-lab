@regression @test-hooks @remembering-mangopay
Feature: Refunds — an admin gives money back (POST /admin/payins/{id}/refunds, ADR 0015)

  # Mangopay is the mock that remembers (npm run test:karate:refunds): it limits the refunds to the pay-in, does one for each key,
  # answers CREATED first, and notifies the result. The session of the admin comes from the test hooks.

  Background:
    * if (!mangopayUrl) karate.fail('@remembering-mangopay needs -DmangopayUrl: use bash scripts/karate.sh refunds')
    * url baseUrl
    * callonce read('classpath:common/setup.feature')
    * def admin = callonce read('classpath:common/test-session.feature') { role: 'admin' }
    * def refund = function(payin, cents, more){ return karate.call('classpath:common/refund.feature', karate.merge({ payinId: payin.id, cents: cents, cookie: admin.cookie }, more || {})) }
    * def detailOf = function(payin){ return karate.call('classpath:common/get-as.feature', { path: '/admin/payins/' + payin.id, cookie: admin.cookie }).response }
    * configure headers = { Cookie: '#(admin.cookie)' }
    * configure retry = { count: 40, interval: 250 }

  Scenario: a part, then the rest: recorded at once, done when Mangopay says so, and the payer sees it
    * def paid = call read('classpath:common/paid-payin.feature')
    * match paid.payin.status == 'SUCCEEDED'
    * def first = refund(paid.payin, 1000)
    * match first.responseStatus == 201
    * match first.response == contract.schema('Refund')
    * match first.response contains { payinId: '#(paid.payin.id)', status: 'CREATED', amount: { value: 1000, currency: 'EUR' } }
    * match data.headerOf(first, 'Idempotent-Replayed') == 'false'
    # nothing is given back yet, but these 10.00 cannot be asked a second time
    * match refund(paid.payin, 1501).response.code == 'REFUND_EXCEEDS_PAYIN'
    * match refund(paid.payin, 1500).responseStatus == 201
    Given path 'payins', paid.payin.id
    And header Cookie = paid.cookie
    And retry until response.refundedAmount && response.refundedAmount.value == 2500
    When method get
    Then match response == contract.schema('Payin')
    # its status and its date stay those of the payment
    And match response contains { status: 'SUCCEEDED', updatedAt: '#(paid.payin.updatedAt)' }
    * def detail = detailOf(paid.payin)
    * match detail == contract.schema('AdminPayin')
    * match detail.refunds[*].status == ['SUCCEEDED', 'SUCCEEDED']
    * match detail.refunds[*].amount.value contains only [1000, 1500]
    * match refund(paid.payin, 1).responseStatus == 422

  Scenario: the same key is the same refund, also 5 times at once; with another amount it is refused
    * def paid = call read('classpath:common/paid-payin.feature')
    * def key = data.key()
    * def headers = { 'Idempotency-Key': '#(key)', Cookie: '#(admin.cookie)' }
    * def results = concurrent.post(baseUrl + '/admin/payins/' + paid.payin.id + '/refunds', headers, { amount: { value: 2000, currency: 'EUR' } }, 5)
    * match each results contains { status: 201 }
    * match karate.distinct(karate.map(results, function(r){ return r.body.id })) == '#[1]'
    * def fresh = karate.filter(results, function(r){ return r.headers['idempotent-replayed'] == 'false' })
    * match fresh == '#[1]'
    * def other = refund(paid.payin, 100, { key: key })
    * match other.responseStatus == 422
    * match other.response == contract.schema('Error')
    * match other.response.code == 'IDEMPOTENCY_KEY_REUSED'
    * match detailOf(paid.payin).refunds == '#[1]'

  Scenario: a payment that has not succeeded has nothing to give back
    * def waiting = call read('classpath:common/create-payin.feature')
    * def declined = call read('classpath:common/paid-payin.feature') { choice: 'decline' }
    * match declined.payin.status == 'FAILED'
    * def refused = [ '#(refund(waiting.payin, 1))', '#(refund(declined.payin, 1))' ]
    * match each refused contains { responseStatus: 409 }
    * match each refused[*].response == contract.schema('Error')
    * match each refused[*].response contains { code: 'PAYIN_NOT_REFUNDABLE' }

  Scenario Outline: refused, and nothing is recorded — <case>
    * def paid = callonce read('classpath:common/paid-payin.feature')
    * def res = refund(paid.payin, <cents>, <more>)
    * match res.responseStatus == <status>
    * match res.response == contract.schema('Error')
    * match res.response.code == '<code>'
    * match detailOf(paid.payin).refunds == []

    Examples:
      | case                  | cents  | more                       | status | code                 |
      | 0 cent                | 0      | {}                         | 400    | VALIDATION_ERROR     |
      | negative amount       | -1     | {}                         | 400    | VALIDATION_ERROR     |
      | decimal amount        | 10.5   | {}                         | 400    | VALIDATION_ERROR     |
      | amount as text        | '1000' | {}                         | 400    | VALIDATION_ERROR     |
      | one cent too much     | 2501   | {}                         | 422    | REFUND_EXCEEDS_PAYIN |
      | another currency      | 1000   | { currency: 'USD' }        | 422    | REFUND_EXCEEDS_PAYIN |
      | unknown payment       | 1      | { payinId: 'pay_000000000000' } | 404 | NOT_FOUND            |
      | the payer, not an admin | 1    | { cookie: paid.cookie }    | 403    | FORBIDDEN            |
      | nobody                | 1      | { cookie: null }           | 401    | UNAUTHENTICATED      |

  Scenario: missing Idempotency-Key is refused: without it, a retry would give back twice
    * def paid = call read('classpath:common/paid-payin.feature')
    Given path 'admin', 'payins', paid.payin.id, 'refunds'
    And request { amount: { value: 1, currency: 'EUR' } }
    When method post
    Then status 400
    And match response.code == 'IDEMPOTENCY_KEY_REQUIRED'

  # alone: the dashboard adds up the payments of everybody
  @exclusive
  Scenario: the dashboard follows: the refund waits for its result, then is in the totals
    * def dashboard = function(){ return karate.call('classpath:common/get-as.feature', { path: '/admin/dashboard', cookie: admin.cookie }).response }
    * def eur = function(d){ var found = karate.filter(d.totals, function(t){ return t.currency == 'EUR' }); return found.length ? found[0] : { succeeded: { count: 0, value: 0 }, refunded: { count: 0, value: 0 } } }
    * def before = eur(karate.call('classpath:common/settled-dashboard.feature', { cookie: admin.cookie }).response)
    * def paid = call read('classpath:common/paid-payin.feature')
    * match refund(paid.payin, 1000).response.status == 'CREATED'
    * match eur(dashboard()) contains { succeeded: { count: '#(before.succeeded.count + 1)', value: '#(before.succeeded.value + 2500)' }, refunded: '#(before.refunded)' }
    * def after = karate.call('classpath:common/settled-dashboard.feature', { cookie: admin.cookie }).response
    * match after == contract.schema('Dashboard')
    * match eur(after).refunded == { count: '#(before.refunded.count + 1)', value: '#(before.refunded.value + 1000)' }
