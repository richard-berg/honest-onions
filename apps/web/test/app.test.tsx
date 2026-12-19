import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { App } from "../src/app.tsx";

test("the placeholder page has the product's name as its heading", () => {
  expect(renderToStaticMarkup(createElement(App))).toContain("<h1>Honest Onions</h1>");
});
