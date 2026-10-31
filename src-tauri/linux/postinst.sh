#!/bin/sh
# بعد تثبيت حزمة deb: تحديث قاعدة أنواع MIME (لملفات .م) وذاكرة أيقونات hicolor وربط .م بالمحرر. مشغّلات dpkg في التوزيعة تفعل
# ذلك عادة أيضاً؛ التكرار لا يضر، والفشل لا يوقف التثبيت.
if command -v update-mime-database >/dev/null 2>&1; then update-mime-database /usr/share/mime >/dev/null 2>&1 || true; fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor >/dev/null 2>&1 || true; fi
# ربط ملفات .م بالمحرر (MimeType في ملف .desktop): ذاكرة mimeinfo.cache
if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database -q /usr/share/applications >/dev/null 2>&1 || true; fi
exit 0
