import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseQuotePaste, purchaseTotals } from '../src/lib/purchase.ts'

test('V4: Excel paste preserves Vietnamese decimal quantities and resolves catalog codes', () => {
  const [line] = parseQuotePaste('VT-001\tkg\t1,5\t125.000\t8', [{ id: 'material', code: 'VT-001', name: 'Valve', unit: { code: 'kg' } }])
  assert.equal(line.material_id, 'material')
  assert.equal(line.qty, 1.5)
  assert.equal(line.unit_price, 125000)
  assert.deepEqual(purchaseTotals([line]), { subtotal: 187500, tax: 15000, total: 202500 })
})

test('V4: malformed paste rejects the entire batch instead of silently dropping lines', () => {
  assert.throws(() => parseQuotePaste('Bolt\tkg\t2\t100\t10\nWasher\tbox\t0\t100\t8', []), /Dòng 2/)
  assert.throws(() => parseQuotePaste('Bolt\tkg\t2\tbad\t10', []), /không hợp lệ/)
})
