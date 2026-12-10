# ERPNext 16 + app alda_cim (ASME CIM cho ALDA).
# Mã nguồn app được COPY vào image (chạy production) và bind-mount đè lên khi phát triển (compose.yml).
FROM frappe/erpnext:v16.62.0
COPY --chown=frappe:frappe apps/alda_cim /home/frappe/frappe-bench/apps/alda_cim
RUN cd /home/frappe/frappe-bench \
 && env/bin/pip install --no-cache-dir --no-deps -e apps/alda_cim \
 && ls -1 apps > sites/apps.txt
