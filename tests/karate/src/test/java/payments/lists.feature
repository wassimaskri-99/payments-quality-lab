@regression
Feature: Lists — my payments (GET /payins), everybody's for an admin (GET /admin/payins, /admin/payers)

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')
    * def idsOf = function(items){ return karate.map(items, function(i){ return i.id }) }
    * def list = function(path, cookie, query){ return karate.call('classpath:common/get-as.feature', { path: path, cookie: cookie, query: query }) }

  @smoke
  Scenario: my payments page after page, none lost or repeated, and nothing of somebody else
    * def mine = call read('classpath:common/create-payin.feature')
    * call read('classpath:common/create-payin.feature')
    * def pay = function(){ return karate.http(baseUrl + '/payins').header('Cookie', mine.cookie).header('Idempotency-Key', data.key()).post(mine.payment).body.id }
    * def created = [ '#(mine.payin.id)', '#(pay())', '#(pay())' ]
    * def first = list('/payins', mine.cookie, { limit: '2' })
    * match first.responseStatus == 200
    * match first.response == contract.schema('PayinPage')
    * match first.response.items == '#[2]'
    * def second = list('/payins', mine.cookie, { limit: '2', cursor: first.response.nextCursor })
    * match second.response.nextCursor == '#notpresent'
    * match karate.append(idsOf(first.response.items), idsOf(second.response.items)) contains only created
    * match list('/payins', mine.cookie, { status: 'FAILED' }).response == { items: [] }

  Scenario Outline: a parameter that is not understood is refused, never ignored — <query>
    * def me = callonce read('classpath:common/session.feature')
    * configure headers = { Cookie: '#(me.cookie)' }
    Given path 'payins'
    And param <name> = '<value>'
    When method get
    Then status 400
    And match response == contract.schema('Error')
    And match response.code == 'VALIDATION_ERROR'

    Examples:
      | query                    | name    | value            |
      | the payments of a payer  | payerId | usr_000000000000 |
      | an unknown status        | status  | PAID             |
      | limit 0                  | limit   | 0                |
      | limit 101                | limit   | 101              |
      | a cursor made by hand    | cursor  | b3BhcXVl         |

  @test-hooks
  Scenario: an admin finds a payment with its payer, by every filter at once, and its detail
    * def theirs = call read('classpath:common/create-payin.feature')
    * def admin = call read('classpath:common/test-session.feature') { role: 'admin' }
    * def filters = { payerId: '#(theirs.payin.payerId)', id: '#(theirs.payin.providerPayinId)', status: 'CREATED', currency: 'EUR', minAmount: '2500', maxAmount: '2500' }
    * def page = list('/admin/payins', admin.cookie, filters)
    * match page.responseStatus == 200
    * match page.response == contract.schema('AdminPayinPage')
    * match page.response == { items: [ { payin: '#(theirs.payin)', payer: '#(theirs.payer.user)' } ] }
    * match list('/admin/payins', admin.cookie, karate.merge(filters, { minAmount: '2501' })).response == { items: [] }
    * def detail = list('/admin/payins/' + theirs.payin.id, admin.cookie, {})
    * match detail.response == contract.schema('AdminPayin')
    * match detail.response contains { payin: '#(theirs.payin)', payer: '#(theirs.payer.user)', refunds: [] }
    * match list('/admin/payins/pay_000000000000', admin.cookie, {}).responseStatus == 404
    * def unknown = list('/admin/payins', admin.cookie, { email: 'somebody' })
    * match unknown.responseStatus == 400
    * match unknown.response.code == 'VALIDATION_ERROR'

  @test-hooks
  Scenario: an admin finds a payer by its id, and nothing by a name: a query string ends in logs
    * def somebody = call read('classpath:common/session.feature')
    * def admin = call read('classpath:common/test-session.feature') { role: 'admin' }
    * def page = list('/admin/payers', admin.cookie, { id: somebody.user.id })
    * match page.response == contract.schema('UserPage')
    * match page.response == { items: [ '#(somebody.user)' ] }
    * match list('/admin/payers', admin.cookie, { email: 'ada@example.com' }).responseStatus == 400
