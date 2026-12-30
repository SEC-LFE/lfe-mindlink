import test from "node:test";
import assert from "node:assert/strict";
import { extractWikilinks } from "./wikilink.js";

test("extractWikilinks handles plain, aliased and heading links", () => {
  assert.deepEqual(extractWikilinks("[[A]] [[B|alias]] [[C#Heading]] [[D#H|alias]]"), ["A", "B", "C", "D"]);
});

test("extractWikilinks handles Obsidian's escaped pipe inside markdown tables", () => {
  const md = "| [[SLA\\|Service Level Agreement]] | x |\n| [[Folder/Note\\|label]] | y |";
  assert.deepEqual(extractWikilinks(md), ["SLA", "Folder/Note"]);
});

test("extractWikilinks keeps path-qualified targets with parentheses", () => {
  assert.deepEqual(extractWikilinks("[[05 SIEM/36 Lab) Splunk Investigation 3 Solution|solution]]"), [
    "05 SIEM/36 Lab) Splunk Investigation 3 Solution",
  ]);
});
