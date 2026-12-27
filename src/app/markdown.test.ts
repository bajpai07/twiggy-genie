import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { renderInline } from "./markdown";

const html = (s: string) => renderToStaticMarkup(createElement(Fragment, null, ...renderInline(s)));

describe("renderInline (safe inline markdown)", () => {
  it("renders bold, italics and line breaks", () => {
    expect(html("**Biryani Express** is *great*")).toBe("<strong>Biryani Express</strong> is <em>great</em>");
    expect(html("a _b_ c")).toBe("a <em>b</em> c");
    expect(html("line one\nline two")).toBe("line one<br/>line two");
    expect(html("a\r\nb")).toBe("a<br/>b");
  });

  it("leaves plain text, snake_case and unbalanced markers exactly as written", () => {
    expect(html("plain text")).toBe("plain text");
    expect(html("dish_id and place_order stay")).toBe("dish_id and place_order stay");
    expect(html("2 * 3 = 6 and 4 * 5")).toBe("2 * 3 = 6 and 4 * 5");
    expect(html("**not closed")).toBe("**not closed");
    expect(html("* a bullet-looking line")).toBe("* a bullet-looking line");
    expect(html("")).toBe("");
  });

  it("keeps a <script> tag inert text", () => {
    const out = html("hi <script>alert(1)</script> **bold**");
    expect(out).not.toContain("<script");
    expect(out).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(out).toContain("<strong>bold</strong>");
  });

  it("keeps <img onerror> inert text, also inside bold", () => {
    const out = html('<img src=x onerror="alert(1)"> **<img src=x onerror=alert(2)>**');
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img src=x onerror=");
    expect(out).toContain("<strong>&lt;img src=x onerror=alert(2)&gt;</strong>");
  });

  it("does not turn markdown links or html attributes into elements", () => {
    const out = html('[click](javascript:alert(1)) <a href="javascript:alert(1)">x</a>');
    expect(out).not.toContain("<a ");
    expect(out).toContain("[click](javascript:alert(1))");
  });

  it("only ever produces strong, em and br elements", () => {
    const out = html("**a** *b* _c_ <b>d</b> <iframe src=x></iframe>\nz");
    const tags = [...out.matchAll(/<\/?([a-z0-9]+)/gi)].map((m) => m[1]!.toLowerCase());
    expect(new Set(tags)).toEqual(new Set(["strong", "em", "br"]));
  });
});
