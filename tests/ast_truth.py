"""حقيقة مرجعية لاختبار التلوين: رموز المجمّع ومواضع الأنواع والحقول في ملفات مصدرية.

يُشغَّل من اختبار المحرر (tests/corpus.test.ts) ويستورد المجمّع للقراءة فقط. يعتمد على واجهات
داخلية في المجمّع (lexer.tokenize و parser.parse_code وأسماء عقد الشجرة)؛ إن تغيّرت طبع
{"unsupported": السبب} والاختبار يتخطى المقارنة بدل أن يفشل.

الإدخال: أسماء الملفات سطراً سطراً على stdin. الخرج: JSON {ملف: {...}}.
"""
import json
import sys

try:
    from my_compiler.lexer import tokenize
    from my_compiler.parser import parse_code
    from my_compiler import ast_nodes
    from my_compiler.ast_nodes import ASTNode, TypeExpr, StructFieldNode, FuncCallNode
except Exception as e:  # noqa: BLE001
    print(json.dumps({"unsupported": f"{type(e).__name__}: {e}"}, ensure_ascii=False))
    sys.exit(0)

LAYOUT = {"INDENT", "DEDENT", "NEWLINE"}
sys.setrecursionlimit(40000)


def walk(node, out, seen):
    if isinstance(node, TypeExpr):
        out["types"].append([node.line, node.column, node.base])
        for arg in node.args:
            walk(arg, out, seen)
        return
    if isinstance(node, (list, tuple)):
        for item in node:
            walk(item, out, seen)
        return
    if isinstance(node, dict):
        for item in node.values():
            walk(item, out, seen)
        return
    if not isinstance(node, ASTNode) or id(node) in seen:
        return
    seen.add(id(node))
    if isinstance(node, StructFieldNode):
        out["fields"].append([node.line, node.column, node.name])
    if isinstance(node, FuncCallNode):
        for pos in getattr(node, "arg_name_positions", None) or []:
            if pos:
                out["named"].append(list(pos))
    for value in vars(node).values():
        walk(value, out, seen)


def describe(path):
    with open(path, encoding="utf-8") as f:
        code = f.read()
    out = {"tokens": None, "types": [], "fields": [], "named": [], "parsed": False}
    try:
        out["tokens"] = [[t.type, t.line, t.column] for t in tokenize(code.lstrip("﻿")) if t.type not in LAYOUT]
    except Exception as e:  # noqa: BLE001  خطأ لفظي: لا رموز تُقارن
        out["lex_error"] = str(e).strip().splitlines()[0] if str(e).strip() else type(e).__name__
        return out
    try:
        walk(parse_code(code), out, set())
        out["parsed"] = True
    except Exception:  # noqa: BLE001  خطأ نحوي: تبقى مقارنة الرموز
        out["types"], out["fields"], out["named"] = [], [], []
    return out


result = {}
for line in sys.stdin:
    path = line.rstrip("\n")
    if path:
        try:
            result[path] = describe(path)
        except Exception as e:  # noqa: BLE001
            result[path] = {"unsupported": f"{type(e).__name__}: {e}"}
print(json.dumps(result, ensure_ascii=False))
