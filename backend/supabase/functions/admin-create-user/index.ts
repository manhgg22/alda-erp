// Edge Function: admin tạo tài khoản nhân viên.
// Chạy trên máy chủ Supabase (Deno) với SERVICE_ROLE_KEY — khoá này KHÔNG BAO GIỜ được đưa vào frontend.
// Deploy: supabase functions deploy admin-create-user
import { createClient } from 'npm:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const url = Deno.env.get('SUPABASE_URL')!
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

    // 1) Xác minh người gọi là admin (dựa trên JWT của chính họ)
    const jwt = (req.headers.get('Authorization') ?? '').replace('Bearer ', '')
    const { data: caller } = await admin.auth.getUser(jwt)
    if (!caller?.user) return json({ error: 'Chưa đăng nhập' }, 401)
    const { data: prof } = await admin.from('profiles').select('role_id, active').eq('id', caller.user.id).single()
    if (prof?.role_id !== 'admin' || !prof.active) return json({ error: 'Chỉ quản trị viên được tạo tài khoản' }, 403)

    // 2) Kiểm tra dữ liệu
    const { email, full_name, role_id, password } = await req.json()
    if (!email || !full_name || !password) return json({ error: 'Thiếu email, họ tên hoặc mật khẩu' }, 400)
    if (String(password).length < 8) return json({ error: 'Mật khẩu tạm tối thiểu 8 ký tự' }, 400)
    const { data: role } = await admin.from('roles').select('id').eq('id', role_id ?? 'base').single()
    if (!role) return json({ error: 'Vai trò không tồn tại' }, 400)

    // 3) Tạo user (trigger handle_new_user tự tạo profile), buộc đổi mật khẩu lần đầu
    const { data: created, error } = await admin.auth.admin.createUser({
      email, password, email_confirm: true,
      user_metadata: { full_name, must_change_password: true },
    })
    if (error) return json({ error: error.message }, 400)

    await admin.from('profiles').update({ full_name, role_id: role.id }).eq('id', created.user.id)
    return json({ id: created.user.id })
  } catch (e) {
    return json({ error: (e as Error).message }, 500)
  }
})
