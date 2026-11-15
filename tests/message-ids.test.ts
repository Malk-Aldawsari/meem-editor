// عقد الأدوات 2 (ميم 0.8.0): معرّف ثابت لكل رسالة (E0001 ...)، وحذف المهجور (حقل deprecated والخياران
// --list-deprecated و--deny-deprecated)، وصيغ النص \r و\xHH و\uHHHH. ما يخص المحرر منها: العرض والتلوين.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Text } from "@codemirror/state";
import { toEditorDiagnostics } from "../src/language/diagnostics";
import { buildProblems } from "../src/language/problems";
import { commonTypes } from "../src/language/info";
import { check, compiler, tables, tokenize } from "./helpers";

const contract2 = () => (tables().info.contract ?? 1) >= 2;

test("معرّف الرسالة: في كل تشخيص، وفي وسم تلميح المحرر كما يكتبه المجمّع، ويبقى في قائمة المشاكل", { skip: !contract2() }, () => {
  // تحذير يبقى تحذيراً في كل إصدار (E0271: تعريف يحجب اسماً مستورداً؛ «تعبير بلا عمل» E0274 صار خطأ في 0.17)، وخطأ
  const { float } = commonTypes(tables());
  const source = `استورد رياضيات\nداله جذر(س ${float}) ${float}:\n    ارجع س\nاطبع(غير_معرف)\n`;
  const result = check(source);
  assert.equal(result.diagnostics.length, 2, JSON.stringify(result.diagnostics.map((d) => [d.id, d.message])));
  for (const d of result.diagnostics) assert.match(String(d.id), /^E\d{4}$/, JSON.stringify(d));
  const [warning, error] = [...result.diagnostics].sort((a, b) => a.line - b.line);
  // معرّفات العقد نفسه (tools-contract.md، «ما تغيّر في 0.8.0»): ثابتة لا تتغير بتحسين نص الرسالة
  assert.deepEqual([warning.id, warning.severity, error.id, error.severity], ["E0271", "warning", "E0138", "error"]);
  const marks = toEditorDiagnostics(Text.of(source.split("\n")), result.diagnostics);
  assert.ok(marks.some((m) => m.message.startsWith("[تحذير دلالي E0271] ")), marks.map((m) => m.message).join(" | "));
  assert.ok(marks.some((m) => m.message.startsWith("[خطأ دلالي E0138] ")));
  // قائمة المشاكل تحمل التشخيص كما هو (فيه id) فيعرضه صفّها وزر نسخه
  assert.deepEqual(buildProblems("ا.م", result.diagnostics, "/").map((p) => p.diag.id).sort(), ["E0138", "E0271"]);
  // ووسم التشخيص النصي على stderr فيه المعرّف أيضاً
  const text = compiler(["--check", "--stdin", "س.م"], source);
  assert.match(text.stderr, /\[خطأ دلالي E0138\]/);
});

test("المهجور محذوف: لا حقل deprecated، ولا الخياران في --list-options، والصيغ القديمة أخطاء بمعرّفاتها", { skip: !contract2() }, () => {
  const result = check("ق = []\nم[3] = [1, 2, 3]\nهيكل نقطة:\n    س\n") as unknown as Record<string, unknown> & { diagnostics: Record<string, unknown>[]; summary: Record<string, unknown> };
  assert.ok(!("deprecated" in result.summary), JSON.stringify(result.summary));
  assert.ok(result.diagnostics.every((d) => !("deprecated" in d)));
  const byId = Object.fromEntries(result.diagnostics.map((d) => [d.id, d.severity]));
  for (const id of ["E0398", "E0392", "E0391"]) assert.equal(byId[id], "error", `${id}: ${JSON.stringify(byId)}`);
  const options = JSON.parse(compiler(["--list-options", "--json"]).stdout).options.map((o: { name: string }) => o.name);
  assert.ok(!options.includes("--deny-deprecated") && !options.includes("--list-deprecated"), options.join(" "));
  const features = tables().info.features;
  assert.ok(!features.includes("deny-deprecated") && !features.includes("list-deprecated") && features.includes("message-ids"));
  // تمرير الخيار المحذوف خطأ استعمال (رمز 1): المحرر لا يمرّره أبداً (خياراته من --list-options)
  assert.equal(compiler(["--deny-deprecated", "--check", "--stdin", "س.م"], "اطبع(1)\n").code, 1);
});

test("صيغ النص منذ 0.8.0: \\r و\\xHH و\\uHHHH تُلوَّن صيغةً من وصف المجمّع، وما سواها نص كما كُتب", { skip: !(tables().info.string.numeric_escapes) }, () => {
  const toks = tokenize('س = "ا\\x41\\u0628\\r\\q"\nر = \'\\x41\'\n');
  const kinds = (text: string) => toks.filter((t) => t.text === text).map((t) => t.kind);
  for (const esc of ["\\x41", "\\u0628", "\\r"]) assert.deepEqual(kinds(esc), ["Escape"], `${esc}: ${JSON.stringify(toks)}`);
  assert.ok(!toks.some((t) => t.kind === "Escape" && t.text.startsWith("\\q")), "\\q ليست صيغة");
  assert.deepEqual(kinds("'\\x41'"), ["Character"]);
  assert.ok(!toks.some((t) => t.kind === "Invalid"), JSON.stringify(toks));
  // والمجمّع يقبل البرنامج نفسه
  assert.equal(check('س = "ا\\x41\\u0628\\r\\q"\nر = \'\\x41\'\nاطبع(س, ر)\n').summary.errors, 0);
});

test("رابط المعرّف: صفحة الرسالة في فهرس الأخطاء على meemlang.org، ولا رابط لغير المعرّف", async () => {
  const { errorPageUrl } = await import("../src/language/problems");
  assert.equal(errorPageUrl("E0138"), "https://meemlang.org/docs/errors/catalog/#E0138");
  for (const bad of [null, undefined, "", "E138", "E01380", "e0138", "E0138#x", "../E0138"]) assert.equal(errorPageUrl(bad), null, String(bad));
});
