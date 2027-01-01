// The French explanations of a refused expression. The engine writes them in English without a code, so the client
// recognizes the text. The first test reads the engine's source: a new or reworded explanation fails here until
// src/client/locales/fr-CA.js has it.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { Window } from "happy-dom";
import { ApiError, errorLines } from "../../src/client/core/api.js";
import { openDialog } from "../../src/client/core/dialog.js";
import { localizedExpressionError } from "../../src/client/core/localization.js";
import { expressionErrors } from "../../src/client/locales/fr-CA.js";

const engine = "src/InteractiveReport.Core/Expressions";
const sources = readdirSync(engine).filter(name => name.endsWith(".cs")).map(name => readFileSync(`${engine}/${name}`, "utf8"));

/** Reads the C# string that starts at `at`; `hole` supplies the value of each interpolated expression. */
function readString(source, at, hole) {
    const interpolated = source[at] === "$";
    let index = at + (interpolated ? 2 : 1), text = "";
    while (source[index] !== '"') {
        if (interpolated && source[index] === "{") {
            let end = index + 1;
            for (let depth = 1; depth; end++) depth += source[end] === "{" ? 1 : source[end] === "}" ? -1 : 0;
            text += hole(source.slice(index + 1, end - 1));
            index = end;
        } else if (source[index] === "\\") { text += source[index + 1]; index += 2; }
        else text += source[index++];
    }
    return { text, end: index + 1 };
}

/** Lists the texts one C# argument can evaluate to: each branch of a conditional, with concatenations joined. */
function textsOf(source, start, hole) {
    const texts = [];
    let joined = false;
    for (let index = start, depth = 0; depth >= 0; index++) {
        const at = source[index];
        if (at === '"' || at === "$" && source[index + 1] === '"') {
            const { text, end } = readString(source, index, hole);
            if (joined) texts[texts.length - 1] += text; else texts.push(text);
            joined = /^\s*\+\s*\$?"/.test(source.slice(end, end + 200));
            index = end - 1;
        } else depth += at === "(" ? 1 : at === ")" ? -1 : 0;
    }
    // A conditional compares before it chooses: `b.Op == "-" ? …` is no text of its own.
    return texts.filter(text => text.length > 1);
}

const allMatches = (pattern, hole) => sources.flatMap(source =>
    [...source.matchAll(pattern)].flatMap(match => textsOf(source, match.index + match[0].length, hole)));

test("every explanation the engine can write has a French translation", () => {
    const whats = allMatches(/a\.Require\(\w+, (?=\$?")/g, () => "number");
    const wheres = allMatches(/RequireConcatable\(\w+, /g, () => "");
    assert.ok(whats.length > 15 && wheres.length === 2, "the argument rules were read");
    const samples = [];
    // `what` and `where` are passed in by the callers, so a text with one of them stands for several.
    for (const what of whats)
        for (const where of wheres) samples.push(...allMatches(/new ExprError\(/g, hole =>
            /[Pp]os(ition)?\b|\+ 1$/.test(hole) ? "12"
                : /Kind/.test(hole) ? "text"
                    : hole === "what" ? what
                        : hole === "where" ? where
                            : hole.includes("== 1 ?") ? "s"
                                : "X"));
    samples.push(...allMatches(/=> \(null, /g, () => "X"), ...allMatches(/return \(null, (?=")/g, () => "X"),
        "ROUND takes 1 argument, got 2");
    const texts = [...new Set(samples)];
    assert.ok(texts.length > 70, `the engine's texts were read (${texts.length})`);
    assert.deepEqual(texts.filter(text => localizedExpressionError(text, "fr-CA") === text), []);
});

test("a translation keeps the changing parts, in the reader's words", () => {
    const french = text => localizedExpressionError(text, "fr-CA").replaceAll("\u00a0", " ");
    assert.equal(french("unexpected end of expression"), "fin inattendue de l’expression");
    assert.equal(french("unexpected ')' at position 14"), "« ) » inattendu à la position 14");
    assert.equal(french("unexpected character '!' at position 3 (use '<>' or '!=' for not-equal)"),
        "caractère « ! » inattendu à la position 3 (utilisez « <> » ou « != » pour « différent de »)");
    assert.equal(french("'=' compares values of the same type (got text and number) at position 8"),
        "« = » compare des valeurs du même type (reçu : texte et nombre), à la position 8");
    assert.equal(french("unknown column 'Montant $& net' at this transformation stage"),
        "colonne « Montant $& net » inconnue à cette étape");
    assert.equal(french("a text from a later server"), "a text from a later server");
    assert.equal(localizedExpressionError("unexpected end of expression", "en"), "unexpected end of expression");
    for (const [template, translation] of Object.entries(expressionErrors)) {
        const names = text => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]))];
        const known = names(template);
        assert.deepEqual(names(translation).filter(name => !known.includes(name)), [], `${template} names every part its translation uses`);
    }
});

const refused = () => new ApiError({
    code: "IR-1201",
    details: "tables.base.composables[3].filters[0].expr: unexpected end of expression\ntables.base.composables[1]: unknown kind",
    validation: {
        "tables.base.composables[3].filters[0].expr": ["unexpected end of expression"],
        "tables.base.composables[1]": ["unknown kind"],
    },
}, 400);

test("the report's banner names the place of a refused expression, and the editor's window leaves it out", t => {
    assert.deepEqual(errorLines(refused(), "fr-CA").slice(2), [
        "tables.base.composables[3].filters[0].expr: fin inattendue de l’expression",
        "tables.base.composables[1]: unknown kind",
    ]);

    const window = new Window({ url: "https://host.example/report" });
    Object.assign(globalThis, { window, document: window.document, Node: window.Node, ShadowRoot: window.ShadowRoot });
    window.document.documentElement.lang = "fr-CA";
    const shown = options => {
        const dialog = openDialog({ title: "Filtre", build() {}, onApply() {}, ...options });
        t.after(() => dialog.close());
        dialog.setError(refused());
        return [...dialog.root.querySelectorAll(".ir-dialog-error > div")].slice(2).map(line => line.textContent);
    };
    assert.deepEqual(shown(), ["fin inattendue de l’expression", "tables.base.composables[1]: unknown kind"],
        "only an expression stands in front of the reader; another setting still needs its place");
    assert.deepEqual(shown({ expressionPaths: true }), errorLines(refused(), "fr-CA").slice(2),
        "a window that takes a whole document says where in it the expression is");
});
