@ignore
Feature: Shared setup — test data helpers and the response schemas read from the OpenAPI contracts

  # Called once per feature from its Background (callonce): every scenario gets `data`, `contract`, `ledgerContract`.
  Scenario:
    * def data = call read('classpath:common/data.js')
    * def toContract = read('classpath:common/contract.js')
    * def contract = toContract(read('file:' + contractsDir + '/payments-api.yaml'))
    * def ledgerContract = toContract(read('file:' + contractsDir + '/ledger-view.yaml'))
