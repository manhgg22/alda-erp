// Chế độ nhúng từ web ALDA: chỉ hiện phần BOM.
// alda_cim.embed.login đặt cookie "alda_embed=bom". Khi có cookie này, desk ẩn dock và thanh bên,
// và mọi điều hướng ra ngoài BOM đều bị đưa về danh sách BOM.
// Đây chỉ là lớp giao diện: quyền thật vẫn do role ERPNext của từng người quyết định.
(function () {
	const scope = (document.cookie.match(/(?:^|;\s*)alda_embed=([^;]+)/) || [])[1];
	if (scope !== "bom") return;

	const DOCTYPES = ["BOM"];
	const REPORTS = ["BOM Explorer", "BOM Search", "BOM Stock Report", "BOM Stock Calculated"];

	document.documentElement.classList.add("alda-embed");
	const mark = () => document.body && document.body.classList.add("alda-embed");
	mark();
	document.addEventListener("DOMContentLoaded", mark);

	function allowed(route) {
		if (!route || !route.length) return false;
		const [view, name] = route;
		if (["List", "Form", "Tree", "Report", "Kanban"].includes(view)) return DOCTYPES.includes(name);
		if (view === "query-report") return REPORTS.includes(name);
		return false;
	}

	function guard() {
		if (!window.frappe || !frappe.get_route) return;
		if (!allowed(frappe.get_route())) frappe.set_route("List", "BOM");
	}

	$(document).on("app_ready", function () {
		mark();
		guard();
		frappe.router.on("change", guard);
	});
})();
