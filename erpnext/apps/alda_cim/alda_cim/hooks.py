app_name = "alda_cim"
app_title = "ALDA CIM"
app_publisher = "ALDA"
app_description = "ALDA ASME CIM: MTC, han WPS/PQR/WPQ, ITP, ho so, cong chan nghiep vu, agent gateway"
app_email = "dev@alda.local"
app_license = "mit"

# Apps
# ------------------

# required_apps = []

# Each item in the list will be shown as an app in the apps page
# add_to_apps_screen = [
# 	{
# 		"name": "alda_cim",
# 		"logo": "/assets/alda_cim/logo.png",
# 		"title": "ALDA CIM",
# 		"route": "/alda_cim",
# 		"has_permission": "alda_cim.api.permission.has_app_permission",
# 	}
# ]

# The dock, the rail down the left of the desk, is a document rather than a hook. Author it in
# Manage Dock on a developer-mode site and press Export to App, and it is written to
# `alda_cim/dock/alda_cim/alda_cim.json` for git to carry. An app that ships none has no
# rail: its sidebar gets a switcher in the header instead.
#
# A companion app, one that extends a host app rather than standing on its own, says so with
# `mount_on` on that same record, and its entries are appended to the host's rail. Mounting keeps
# the companion off the apps screen, so it takes precedence over any add_to_apps_screen above.

# Includes in <head>
# ------------------

# include js, css files in header of desk.html
app_include_css = "/assets/alda_cim/css/alda_embed.css"
app_include_js = "/assets/alda_cim/js/alda_embed.js"

# Đăng nhập thường (không qua web ALDA) thì xoá cờ chế độ nhúng BOM
on_session_creation = "alda_cim.embed.clear_embed_flag"

# include js, css files in header of web template
# web_include_css = "/assets/alda_cim/css/alda_cim.css"
# web_include_js = "/assets/alda_cim/js/alda_cim.js"

# include custom scss in every website theme (without file extension ".scss")
# website_theme_scss = "alda_cim/public/scss/website"

# include js, css files in header of web form
# webform_include_js = {"doctype": "public/js/doctype.js"}
# webform_include_css = {"doctype": "public/css/doctype.css"}

# include js in page
# page_js = {"page" : "public/js/file.js"}

# include js in doctype views
# doctype_js = {"doctype" : "public/js/doctype.js"}
# doctype_list_js = {"doctype" : "public/js/doctype_list.js"}
# doctype_kanban_js = {"doctype" : "public/js/doctype_kanban.js"}
# doctype_tree_js = {"doctype" : "public/js/doctype_tree.js"}
# doctype_calendar_js = {"doctype" : "public/js/doctype_calendar.js"}

# Svg Icons
# ------------------
# include app icons in desk
# app_include_icons = "alda_cim/public/icons.svg"

# Home Pages
# ----------

# application home page (will override Website Settings)
# home_page = "login"

# website user home page (by Role)
# role_home_page = {
# 	"Role": "home_page"
# }

# Generators
# ----------

# automatically create page for each record of this doctype
# website_generators = ["Web Page"]

# automatically load and sync documents of this doctype from downstream apps
# importable_doctypes = [doctype_1]

# Jinja
# ----------

# add methods and filters to jinja environment
# jinja = {
# 	"methods": "alda_cim.utils.jinja_methods",
# 	"filters": "alda_cim.utils.jinja_filters"
# }

# Installation
# ------------

# before_install = "alda_cim.install.before_install"
# after_install = "alda_cim.install.after_install"

# Uninstallation
# ------------

# before_uninstall = "alda_cim.uninstall.before_uninstall"
# after_uninstall = "alda_cim.uninstall.after_uninstall"

# Integration Setup
# ------------------
# To set up dependencies/integrations with other apps
# Name of the app being installed is passed as an argument

# before_app_install = "alda_cim.utils.before_app_install"
# after_app_install = "alda_cim.utils.after_app_install"

# Integration Cleanup
# -------------------
# To clean up dependencies/integrations with other apps
# Name of the app being uninstalled is passed as an argument

# before_app_uninstall = "alda_cim.utils.before_app_uninstall"
# after_app_uninstall = "alda_cim.utils.after_app_uninstall"

# Build
# ------------------
# To hook into the build process

# after_build = "alda_cim.build.after_build"

# To hook into the build process of other apps
# The list of apps being built is passed as an argument

# after_app_build = "alda_cim.build.after_app_build"

# Desk Notifications
# ------------------
# See frappe.core.notifications.get_notification_config

# notification_config = "alda_cim.notifications.get_notification_config"

# Awesome Bar
# -----------
# Extra search results: list of dicts with label, description, route, index.
# route: ["List", "ToDo"], "/desk/docs/some/page", or "https://example.com"
# awesomebar_search = ["alda_cim.search.awesomebar_results"]

# Permissions
# -----------
# Permissions evaluated in scripted ways

# permission_query_conditions = {
# 	"Event": "frappe.desk.doctype.event.event.get_permission_query_conditions",
# }
#
# has_permission = {
# 	"Event": "frappe.desk.doctype.event.event.has_permission",
# }

# Document Events
# ---------------
# Hook on document methods and events

# doc_events = {
# 	"*": {
# 		"on_update": "method",
# 		"on_cancel": "method",
# 		"on_trash": "method"
# 	}
# }

# Scheduled Tasks
# ---------------

# scheduler_events = {
# 	"all": [
# 		"alda_cim.tasks.all"
# 	],
# 	"daily": [
# 		"alda_cim.tasks.daily"
# 	],
# 	"hourly": [
# 		"alda_cim.tasks.hourly"
# 	],
# 	"weekly": [
# 		"alda_cim.tasks.weekly"
# 	],
# 	"monthly": [
# 		"alda_cim.tasks.monthly"
# 	],
# }

# Testing
# -------

# before_tests = "alda_cim.install.before_tests"

# Extend DocType Class
# ------------------------------
#
# Specify custom mixins to extend the standard doctype controller.
# extend_doctype_class = {
# 	"Task": "alda_cim.custom.task.CustomTaskMixin"
# }

# Overriding Methods
# ------------------------------
#
# override_whitelisted_methods = {
# 	"frappe.desk.doctype.event.event.get_events": "alda_cim.event.get_events"
# }
#
# each overriding function accepts a `data` argument;
# generated from the base implementation of the doctype dashboard,
# along with any modifications made in other Frappe apps
# override_doctype_dashboards = {
# 	"Task": "alda_cim.task.get_dashboard_data"
# }

# exempt linked doctypes from being automatically cancelled
#
# auto_cancel_exempted_doctypes = ["Auto Repeat"]

# Ignore links to specified DocTypes when deleting documents
# -----------------------------------------------------------

# ignore_links_on_delete = ["Communication", "ToDo"]

# Request Events
# ----------------
# before_request = ["alda_cim.utils.before_request"]
# after_request = ["alda_cim.utils.after_request"]

# Job Events
# ----------
# before_job = ["alda_cim.utils.before_job"]
# after_job = ["alda_cim.utils.after_job"]

# User Data Protection
# --------------------

# user_data_fields = [
# 	{
# 		"doctype": "{doctype_1}",
# 		"filter_by": "{filter_by}",
# 		"redact_fields": ["{field_1}", "{field_2}"],
# 		"partial": 1,
# 	},
# 	{
# 		"doctype": "{doctype_2}",
# 		"filter_by": "{filter_by}",
# 		"partial": 1,
# 	},
# 	{
# 		"doctype": "{doctype_3}",
# 		"strict": False,
# 	},
# 	{
# 		"doctype": "{doctype_4}"
# 	}
# ]

# Authentication and authorization
# --------------------------------

# auth_hooks = [
# 	"alda_cim.auth.validate"
# ]

# on_social_login = "alda_cim.auth.on_social_login"

# Automatically update python controller files with type annotations for this app.
# export_python_type_annotations = True

# default_log_clearing_doctypes = {
# 	"Logging DocType Name": 30  # days to retain logs
# }

# Translation
# ------------
# List of apps whose translatable strings should be excluded from this app's translations.
# ignore_translatable_strings_from = []


# ─────────────────────────── ALDA CIM ───────────────────────────
required_apps = ["erpnext"]

before_migrate = "alda_cim.setup.before_migrate"
after_migrate = "alda_cim.setup.after_migrate"
after_install = "alda_cim.setup.after_install"

doc_events = {
	"Project": {
		"autoname": "alda_cim.milestones.project_autoname",
		"validate": "alda_cim.milestones.project_validate",
		"after_insert": "alda_cim.milestones.project_after_insert",
	},
	"Item": {"validate": "alda_cim.gates.item_validate"},
	"Sales Order": {
		"before_submit": "alda_cim.gates.sales_order_before_submit",
		"on_submit": "alda_cim.milestones.sales_order_on_submit",
	},
	"Purchase Order": {
		"before_submit": "alda_cim.gates.purchase_order_before_submit",
		"on_submit": "alda_cim.milestones.purchase_order_on_submit",
	},
	"Purchase Receipt": {
		"before_submit": "alda_cim.gates.purchase_receipt_before_submit",
		"on_submit": "alda_cim.milestones.purchase_receipt_on_submit",
	},
	"BOM": {
		"before_submit": "alda_cim.gates.bom_before_submit",
		"on_submit": "alda_cim.milestones.bom_on_submit",
	},
	"Work Order": {"before_submit": "alda_cim.gates.work_order_before_submit"},
	"Job Card": {"before_submit": "alda_cim.gates.job_card_before_submit"},
	"Stock Entry": {
		"before_submit": "alda_cim.gates.stock_entry_before_submit",
		"on_submit": "alda_cim.milestones.stock_entry_on_submit",
	},
	"Quality Inspection": {
		"before_insert": "alda_cim.quality.qi_before_insert",
		"validate": "alda_cim.quality.qi_validate",
		"before_submit": "alda_cim.quality.qi_before_submit",
		"on_submit": "alda_cim.quality.qi_on_submit",
	},
	"Non Conformance": {"validate": "alda_cim.quality.ncr_validate"},
	"Delivery Note": {
		"before_submit": "alda_cim.gates.delivery_note_before_submit",
		"on_submit": [
			"alda_cim.gates.delivery_note_on_submit",
			"alda_cim.milestones.delivery_note_on_submit",
		],
	},
}

scheduler_events = {
	"daily": ["alda_cim.alda_welding.doctype.welder_qualification.welder_qualification.expire_all"],
}
