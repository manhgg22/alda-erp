import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildFlange, buildShaft, defaultFlange, defaultShaft, flangeFrom, shaftFrom } from '../src/lib/drawingParams.ts'

test('mặt bích mặc định hợp lệ, count là số nguyên, không gửi phase/scale', () => {
  const { errors, params } = buildFlange(defaultFlange())
  assert.deepEqual(errors, [])
  assert.deepEqual(params.bolts, { count: 6, pcd: 120, diameter: 12 })
  assert.equal('scale' in params, false)
})

test('mặt bích: chặn thông số OmniCAD sẽ từ chối', () => {
  const bad = (patch: object) => assert.ok(buildFlange({ ...defaultFlange(), ...patch }).errors.length, JSON.stringify(patch))
  bad({ thickness: '' })
  bad({ boss_height: '0' })
  bad({ bore: '80' })
  bad({ count: '5' })
  bad({ count: '26' })
  bad({ pcd: '90' })          // PCD > cổ nhưng lỗ chạm cổ
  bad({ pcd: '147' })         // chạm vát mép
  bad({ edge_chamfer: '9' })  // 2c >= chiều dày
  bad({ count: '24', bolt_diameter: '16' }) // lỗ chồng nhau
  assert.deepEqual(buildFlange({ ...defaultFlange(), edge_chamfer: '' }).errors, [])
})

test('trục bậc mặc định hợp lệ; chặn đường kính liền kề trùng, góc lượn lớn, đoạn bị ăn hết', () => {
  const ok = buildShaft(defaultShaft())
  assert.deepEqual(ok.errors, [])
  assert.deepEqual(ok.params.fillets, [{ after: 1, radius: 1 }, { after: 2, radius: 1 }])
  const land = (diameter: string, length: string, fillet = '') => ({ diameter, length, fillet })
  const bad = (patch: object) => assert.ok(buildShaft({ ...defaultShaft(), ...patch }).errors.length, JSON.stringify(patch))
  bad({ lands: [land('25', '40')] })
  bad({ lands: [land('25', '40'), land('25', '40')] })
  bad({ lands: [land('25', '40', '5'), land('35', '40')] })
  bad({ lands: [land('25', '2'), land('35', '40')] })
})

test('điền lại form từ phiên bản trước giữ nguyên thông số', () => {
  const f = buildFlange(defaultFlange()).params
  assert.deepEqual(buildFlange(flangeFrom(f)).params, f)
  const s = buildShaft(defaultShaft()).params
  assert.deepEqual(buildShaft(shaftFrom(s)).params, s)
})
