@kafka @test-hooks @remembering-mangopay @exclusive
Feature: Money — a payment and its refund reach the ledger, to the cent (GET /entries, GET /totals)

  # The whole chain: page of Mangopay (mock that remembers) -> webhook -> API -> Kafka -> ledger-worker.
  # @exclusive: the totals are those of the whole ledger, so no other payment may arrive in between.
  # Three callers here (admin, payer, nobody): every request is a step of common/ (tests/karate/README.md, Sessions).

  Background:
    * callonce read('classpath:common/setup.feature')
    * def step = function(name, args){ return karate.call('classpath:common/' + name + '.feature', args || {}) }

  Scenario: 25.00 paid then 10.00 given back: one credit, one debit, and the dashboard agrees with the ledger
    * def admin = step('test-session', { role: 'admin' })
    * def before = step('ledger-totals').eur

    * def paid = step('paid-payin')
    * match paid.payin.status == 'SUCCEEDED'
    * def refund = step('refund', { payinId: paid.payin.id, cents: 1000, cookie: admin.cookie })
    * match refund.responseStatus == 201

    * def after = step('ledger-totals', { debits: before.debits + 1000 })
    * match each after.response == ledgerContract.schema('Total')
    * match after.eur == { currency: 'EUR', credits: '#(before.credits + 2500)', debits: '#(before.debits + 1000)' }

    * def credit = step('ledger-entries', { resourceId: paid.payin.providerPayinId, count: 1 }).entries
    * match credit == '#[1]'
    * match credit[0] == ledgerContract.schema('Entry')
    * match credit[0] contains { type: 'PAYIN_NORMAL_SUCCEEDED', direction: 'credit', amount: { value: 2500, currency: 'EUR' } }

    * def dashboard = step('settled-dashboard', { cookie: admin.cookie }).response
    * match dashboard == contract.schema('Dashboard')
    * match dashboard.ledger == '#[1]'
    * match dashboard.alerts !contains 'LEDGER_GAP'
    * match dashboard.alerts !contains 'LEDGER_UNAVAILABLE'
