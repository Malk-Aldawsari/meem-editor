import assert from "node:assert/strict";
import { test } from "node:test";
import { isPlainLtr, layoutPart, layoutRow, rightPrompt } from "../src/terminal/bidi";

/** القطع بصيغة مقروءة: [جزيرة]  <صندوق>  نص جارٍ */
const show = (texts: string[]) =>
  layoutRow(texts).map((p) => (p.kind === "island" ? `[${p.text}]` : p.kind === "box" ? `<${p.text}>` : p.text)).join("|");

test("مقطع بلا حرف عربي جزيرة يسارية واحدة: العلامات في أوله لا تنتقل لآخره", () => {
  assert.equal(show(["/usr/bin"]), "[/usr/bin]");
  assert.equal(show(["ls -d /usr/*"]), "[ls -d /usr/*]");
  assert.equal(show(["/usr/bin   /usr/include  /usr/lib64"]), "[/usr/bin   /usr/include  /usr/lib64]");
  assert.equal(show(["cmd 2>&1  "]), "[cmd 2>&1]|  ");
  assert.equal(show(["* item one"]), "[* item one]");
  assert.equal(show(["  indented text"]), "  |[indented text]");
  // أرقام وعلامات بلا حروف: يسارية أيضاً (3 + 4 لا تصير 4 + 3)
  assert.equal(show(["3 + 4 = 7"]), "[3 + 4 = 7]");
  assert.equal(show(["42"]), "[42]");
  assert.equal(show([""]), "");
});

test("العربي يُترك لخوارزمية BiDi، واللاتيني بينه جزر", () => {
  assert.equal(show(["مرحبا بالعالم"]), "مرحبا بالعالم");
  assert.equal(show(["العدد 42 من items يساوي 3.14 تقريبا"]), "العدد 42 من |[items]| يساوي 3.14 تقريبا");
  assert.equal(show(["echo abc مرحبا بكم def 123"]), "[echo abc]| مرحبا بكم |[def 123]");
  // كلمة فيها عربي ولاتيني معاً (اسم ملف، مسار) تبقى وحدة يسارية: ترتيب أجزائها هو ترتيب كتابتها
  assert.equal(show(["ملف main.م سطر 12: خطأ في الدالة print"]), "ملف |[main.م]| سطر 12: خطأ في الدالة |[print]");
  assert.equal(show(["cd /tmp/ميم"]), "[cd /tmp/ميم]");
  // اسم ملف عربي خالص بامتداده: عربي
  assert.equal(show(["meem 'عربي.م' --debug-mem"]), "[meem]| 'عربي.م' |[--debug-mem]");
  assert.equal(show(["[خطأ دلالي] سطر 4:6 - المتغير 'x' غير معرف"]), "[خطأ دلالي] سطر 4:6 - المتغير |['x']| غير معرف");
});

test("سطر باروت: الصناديق قطع تُقلب، واسم المستخدم والمسار جزيرتان سليمتان", () => {
  // المقاطع اللونية كما تأتي من الصدفة
  const first = ["┌─[", "geef", "@", "parrot", "]─[", "/tmp/ميم", "]"];
  assert.equal(show(first), "<┌─>|[[geef@parrot]]|<─>|[[/tmp/ميم]]");
  const second = ["└──╼ ", "$", "echo hello world; ls -la /usr"];
  assert.equal(show(second), "<└──╼>| |$|[echo hello world; ls -la /usr]");
  // علامة المحث مقطع لوني مستقل: تبقى في مكانها ولا تنزلق مع ما يُكتب
  assert.equal(show(["└──╼ ", "$"]), "<└──╼>| $");
  assert.equal(show(["└──╼ ", "$", "echo مرحبا"]), "<└──╼>| |$|[echo]| مرحبا");
  // القطع تحفظ حدود المقاطع اللونية (لتُلوَّن) ومواضعها في السطر
  const island = layoutRow(first)[1];
  assert.deepEqual(island.spans, [{ run: 0, from: 2, to: 3 }, { run: 1, from: 0, to: 4 }, { run: 2, from: 0, to: 1 }, { run: 3, from: 0, to: 6 }, { run: 4, from: 0, to: 1 }]);
  assert.equal(island.start, 2);
  const all = layoutRow(second);
  assert.equal(all.map((p) => p.text).join(""), second.join(""), "لا حرف يضيع ولا يتكرر");
});

test("الأسطر اليسارية الخالصة تُعرف (لتُرصّ كتلة واحدة فتتحاذى أعمدتها)", () => {
  assert.equal(isPlainLtr(layoutRow(["/usr/bin   /usr/lib"])), true);
  assert.equal(isPlainLtr(layoutRow(["  PID USER  "])), true);
  assert.equal(isPlainLtr(layoutRow(["مرحبا"])), false);
  assert.equal(isPlainLtr(layoutRow(["echo مرحبا"])), false);
  assert.equal(isPlainLtr(layoutRow(["└──╼ ", "$"])), false);
  assert.equal(isPlainLtr(layoutRow([""])), false);
});

test("علامة المحث الملتصقة قطعة مستقلة (ليُفصل ما بعدها بفراغ مرئي)", () => {
  const typed = layoutRow(["└──╼ ", "$", "echo مرحبا"]);
  assert.deepEqual(typed.map((p) => [p.text, Boolean(p.sign)]), [["└──╼", false], [" ", false], ["$", true], ["echo", false], [" مرحبا", false]]);
  const arabic = layoutRow(["└──╼ ", "$", "مرحبا"]);
  assert.deepEqual(arabic.map((p) => [p.text, Boolean(p.sign)]), [["└──╼", false], [" ", false], ["$", true], ["مرحبا", false]]);
  // محث عادي بعده فراغ: لا علامة مفردة
  assert.equal(layoutRow(["user@host:~", "$ ", "ls"]).some((p) => p.sign), false);
  assert.equal(layoutRow(["└──╼ ", "$", "echo مرحبا"]).map((p) => p.text).join(""), "└──╼ $echo مرحبا");
});

test("المحث الأيمن (RPROMPT): نص في آخر الأعمدة يفصله فراغ واسع والمؤشر قبله", () => {
  const row = "host% ls -la" + " ".repeat(60) + "12:30:05";
  assert.deepEqual(rightPrompt(row, 12, 80, 80), { mainEnd: 12, from: 72 });
  assert.deepEqual(rightPrompt(row, 12, 79, 80), { mainEnd: 12, from: 72 }, "zsh يترك عموداً أخيراً");
  assert.deepEqual(rightPrompt(row, 8, 80, 80), { mainEnd: 12, from: 72 }, "المؤشر وسط الأمر");
  assert.equal(rightPrompt(row, 75, 80, 80), null, "المؤشر بعد الفراغ: ليس محثاً أيمن");
  assert.equal(rightPrompt("ls   -la", 2, 8, 80), null, "لا يصل آخر الأعمدة");
  assert.equal(rightPrompt(" ".repeat(72) + "12:30:05", 0, 80, 80), null, "لا شيء قبله");
  assert.equal(rightPrompt("host% ls", 8, 8, 80), null);
  // الجزءان يُقطَّعان كلٌّ على حدة بإحداثيات السطر
  const texts = ["host% ", "ls -la" + " ".repeat(60), "12:30:05"];
  const main = layoutPart(texts, 0, 12);
  assert.deepEqual(main.map((p) => [p.kind, p.text, p.start]), [["island", "host% ls -la", 0]]);
  assert.deepEqual(main[0].spans, [{ run: 0, from: 0, to: 6 }, { run: 1, from: 0, to: 6 }]);
  const right = layoutPart(texts, 72, 80);
  assert.deepEqual(right.map((p) => [p.kind, p.text, p.start]), [["island", "12:30:05", 72]]);
  assert.deepEqual(right[0].spans, [{ run: 2, from: 0, to: 8 }]);
  const mid = layoutPart(["ab", "cdef"], 1, 4);
  assert.deepEqual(mid[0].spans, [{ run: 0, from: 1, to: 2 }, { run: 1, from: 0, to: 2 }]);
});
