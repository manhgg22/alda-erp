import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canApproveHits, redactActivity, salesColumns, sumLines } from '../src/lib/sales.ts'

test('che giá: người không xem giá không yêu cầu bất kỳ cột tiền nào', () => {
  const money = ['estimated_value', 'subtotal', 'vat_total', 'total', 'value', 'ordered_value', 'approval_hits', 'payment_terms', 'payment_terms_text']
  for (const [name, columns] of Object.entries(salesColumns(false))) {
    assert.deepEqual(columns.split(',').filter((c) => money.includes(c)), [], name)
  }
  assert.ok(salesColumns(true).quote.split(',').includes('total'))
})

test('che giá: nhật ký hệ thống không lộ tên quy tắc giá', () => {
  const body = 'Báo giá BGB-2612-0001 gửi duyệt: Báo giá trên 2 tỷ đồng'
  assert.equal(redactActivity(body, false), 'Báo giá BGB-2612-0001 gửi duyệt')
  assert.equal(redactActivity(body, true), body)
})

test('tiền dòng hàng làm tròn từng dòng như sales_quote_recalc', () => {
  assert.deepEqual(sumLines([
    { qty: 3, unit_price: 333335, discount_pct: 10, vat_rate: 8 },
    { qty: '1', unit_price: '1000', discount_pct: '', vat_rate: 10 },
  ]), { amount: 901005, vat: 72100, total: 973105 })
})

test('quyền duyệt khớp sales_can_approve', () => {
  const hits = [{ name: '', detail: '', approver_role: 'admin' }]
  assert.equal(canApproveHits('admin', false, hits), true)
  assert.equal(canApproveHits('sales', true, hits), false)
  assert.equal(canApproveHits('accountant', true, [{ ...hits[0], approver_role: 'accountant' }]), true)
  assert.equal(canApproveHits('accountant', false, []), false)
})
