import type { PassageRecord } from "@/types";
import { buildLexicalIndex, rankLexicalCandidates } from "@/lib/search/lexical";

const base = {
  collection: "six_classics",
  corpusVersion: "sixclassics-sample-v1",
  textHash: "0".repeat(64),
};

const corpus: PassageRecord[] = [
  {
    ...base,
    id: "lunyu-1-1",
    source: "论语",
    workId: "lunyu",
    workTitle: "论语",
    chapter: "学而篇",
    section: 1,
    text: "学而时习之，不亦说乎？",
  },
  {
    ...base,
    id: "daxue-1-1",
    source: "大学",
    workId: "daxue",
    workTitle: "大学",
    chapter: "经一章",
    section: 1,
    text: "大学之道，在明明德，在亲民，在止于至善。",
  },
  {
    ...base,
    id: "lunyu-1-4",
    source: "论语",
    workId: "lunyu",
    workTitle: "论语",
    chapter: "学而篇",
    section: 4,
    text: "吾日三省吾身：为人谋而不忠乎？与朋友交而不信乎？传不习乎？",
  },
];

describe("rankLexicalCandidates", () => {
  it('keeps indexed rankings identical for phrases, aliases, ties and absent terms', () => {
    const rows = [...corpus, { ...corpus[0]!, id: 'duplicate', text: corpus[0]!.text + '𠮷𠮷 ABC' }];
    const rank = buildLexicalIndex(rows);
    for (const query of ['大学 明德', '知止', '学而时习之', '反省自己哪里做得不够', '星际跃迁', '𠮷𠮷', 'abc', '学', '', '不亦说乎？']) {
      for (const limit of [0, 1, 5, 36]) expect(rank(query, limit)).toEqual(rankLexicalCandidates(rows, query, limit));
    }
  });
  it("preserves pair boundaries and rankings for repeated glyphs and spaces", () => {
    const rows = [
      { ...corpus[0]!, id: "a-repeat", text: "甲甲甲𠮷乙 𠮷乙 𠮷乙" },
      { ...corpus[0]!, id: "b-repeat", text: "甲甲𠮷乙𠮷乙 甲甲" },
      { ...corpus[0]!, id: "c-repeat", text: "甲 甲 𠮷 乙 𠮷乙" },
      { ...corpus[0]!, id: "d-repeat", text: "甲𠮷𠮷乙甲𠮷𠮷乙" },
    ];
    const rank = buildLexicalIndex(rows);

    for (const query of ["甲甲", "𠮷乙", "𠮷𠮷乙", "甲甲 𠮷乙", "甲 甲 𠮷 乙", "甲𠮷𠮷乙"]) {
      for (const limit of [1, rows.length]) {
        expect(rank(query, limit)).toEqual(rankLexicalCandidates(rows, query, limit));
      }
    }
  });

  it("does not count every pair as a phrase when the original separates them", () => {
    const rows = [
      { ...corpus[0]!, id: "parts", text: "甲乙，乙丙，丙丁。𠮷甲，甲乙。" },
      { ...corpus[0]!, id: "whole", text: "𠮷甲乙丙丁。甲乙丙丁。" },
    ];
    const rank = buildLexicalIndex(rows);
    const hits = rank("𠮷甲乙丙丁", 2);
    expect(hits).toEqual(rankLexicalCandidates(rows, "𠮷甲乙丙丁", 2));
    expect(hits[0]!.id).toBe("whole");
    expect(hits[0]!.matchedTerms).toEqual(["𠮷甲乙丙丁", "𠮷甲", "甲乙", "乙丙", "丙丁"]);
    expect(hits[1]!.matchedTerms).not.toContain("𠮷甲乙丙丁");
  });

  it("rewards exact source and text matches", () => {
    const results = rankLexicalCandidates(corpus, "大学 明德", 5);

    expect(results[0]).toMatchObject({
      id: "daxue-1-1",
    });
    expect(results[0]?.lexicalScore).toBeGreaterThan(0);
  });

  it("returns an empty list when there is no lexical overlap", () => {
    expect(rankLexicalCandidates(corpus, "星际跃迁", 5)).toEqual([]);
  });

  it("uses deterministic classical aliases without promoting arbitrary single-character matches", () => {
    const results = rankLexicalCandidates(corpus, "反省自己哪里做得不够", 5);

    expect(results[0]?.id).toBe("lunyu-1-4");
    expect(results[0]?.matchedTerms).toEqual(expect.arrayContaining(["三省", "不忠", "不信"]));
  });
});
