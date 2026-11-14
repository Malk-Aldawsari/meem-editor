// اختصارات لوحة المفاتيح كما تعرضها نافذة «اختصارات لوحة المفاتيح» (F1). قائمة واحدة: ما يُعرض هنا يعمل في
// المحرر، ومعظمه يختبره السيناريو الكامل (src/e2e/scenario.ts، «اختصارات»).

export interface Shortcut {
  /** بدائل تؤدي الأمر نفسه (تُعرض «أ أو ب»). */
  keys: string[];
  what: string;
}

export const SHORTCUTS: Array<{ group: string; items: Shortcut[] }> = [
  {
    group: "الملفات",
    items: [
      { keys: ["Ctrl+S"], what: "حفظ الملف" },
      { keys: ["Ctrl+W"], what: "إغلاق التبويب (يسأل إن كان فيه ما لم يُحفظ)" },
    ],
  },
  {
    group: "التحرير",
    items: [
      { keys: ["Ctrl+Z"], what: "تراجع" },
      { keys: ["Ctrl+Y", "Ctrl+Shift+Z"], what: "إعادة" },
      { keys: ["Ctrl+/"], what: "تعليق السطر أو إلغاء تعليقه" },
      { keys: ["Ctrl+Space"], what: "اقتراحات الإكمال" },
      { keys: ["Ctrl+]"], what: "زيادة الإزاحة" },
      { keys: ["Ctrl+["], what: "إنقاص الإزاحة" },
      { keys: ["Alt+↑"], what: "نقل السطر لأعلى" },
      { keys: ["Alt+↓"], what: "نقل السطر لأسفل" },
      { keys: ["Ctrl+Shift+K"], what: "حذف السطر" },
      { keys: ["Ctrl+D"], what: "تحديد التكرار التالي للكلمة" },
      { keys: ["F12", "Ctrl+Click"], what: "الانتقال إلى تعريف الاسم: في الملف، أو في وحدة مستوردة (وحدة.دالة)، أو حقل وعضو تعداد بعد النقطة" },
      { keys: ["F2"], what: "إعادة تسمية الرمز في الملف كله، ومنه حقل الهيكل ووسائطه المسمّاة (لا تُمسّ النصوص والتعليقات)" },
    ],
  },
  {
    group: "البحث في الملف",
    items: [
      { keys: ["Ctrl+F"], what: "بحث" },
      { keys: ["Ctrl+H"], what: "بحث واستبدال" },
      { keys: ["Enter", "F3"], what: "المطابقة التالية" },
      { keys: ["Shift+Enter", "Shift+F3"], what: "المطابقة السابقة" },
      { keys: ["Ctrl+Alt+G"], what: "الذهاب إلى سطر" },
      { keys: ["Escape"], what: "إغلاق لوحة البحث" },
    ],
  },
  {
    group: "الطرفية",
    items: [
      { keys: ["Ctrl+`"], what: "إظهار الطرفية أو إخفاؤها" },
      { keys: ["Ctrl+Shift+C"], what: "نسخ المحدَّد في الطرفية" },
      { keys: ["Ctrl+Shift+V"], what: "لصق في الطرفية" },
      { keys: ["Ctrl+Shift+F"], what: "بحث في سجل الطرفية" },
      { keys: ["Ctrl+="], what: "تكبير الخط" },
      { keys: ["Ctrl+-"], what: "تصغير الخط" },
      { keys: ["Ctrl+0"], what: "حجم الخط الافتراضي" },
      { keys: ["Ctrl+C"], what: "إيقاف البرنامج الجاري في الطرفية" },
    ],
  },
  {
    group: "عام",
    items: [
      { keys: ["F1"], what: "هذه النافذة" },
      { keys: ["Escape"], what: "إغلاق النافذة المفتوحة" },
    ],
  },
];
