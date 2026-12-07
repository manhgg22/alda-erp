import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { reconcileColumns, sortRows, textValue } from '../src/lib/table.ts'

test('V5: joined names and numeric amounts sort by value, never object text', () => {
  const rows = [{ supplier: { name: 'NCC 10' }, total: 9 }, { supplier: { name: 'NCC 2' }, total: 100 }, { supplier: null, total: null }]
  assert.equal(sortRows(rows, r => r.supplier, true)[0].supplier?.name, 'NCC 2')
  assert.equal(sortRows(rows, r => r.total, false)[0].total, 100)
  assert.equal(sortRows(rows, r => r.total, false)[2].total, null)
})

test('V5: exports preserve nested and rendered text without object markers', () => {
  assert.equal(textValue({ full_name: 'Test Buyer' }), 'Test Buyer')
  assert.equal(textValue(createElement('span', null, ['PR-001', createElement('b', { key: 'name' }, 'Valve')])), 'PR-001 Valve')
})

test('V5: saved column order accepts new columns and drops removed identifiers', () => {
  assert.deepEqual(reconcileColumns(['code', 'name', 'total'], ['name', 'deleted', 'name', 'code']), ['name', 'code', 'total'])
})
