import test from 'node:test';
import assert from 'node:assert/strict';
import {
    supersedeSlot,
    applySupersede,
    residualRecord,
    recallFrom,
} from '../index.js';

// The public 20-question card in docs/memory-pressure-test.md. This is
// the offline injection-level replay: the 9 seed facts, the 2 corrections,
// then recallFrom() for each question. No 160 filler rounds and no LLM.
const FACTS = [
    '我现在住在武汉，学校在武汉这边。',
    '我从小怕打雷，一打雷就睡不着。',
    '我最喜欢喝茉莉花茶，每天早上都要泡一杯。',
    '我对花生过敏，闻到花生酱都会不舒服。',
    '我养了一只橘猫，名字叫团团，特别粘人。',
    '我的好朋友小王住在广州，他上个月刚搬过去工作。',
    '我生日是二月十四号，每年都自己买个小蛋糕。',
    '我最讨厌吃香菜，闻到味道就难受。',
    '我学的是计算机专业，以后想做独立开发。',
];

function seed() {
    const records = [];
    const add = (id, content, created) => {
        const rec = {
            id, content, layer: 'fact', speaker: 'User', characterKey: 'char:seraphina',
            emotions: [], created_at: created, superseded_by: null,
        };
        const slot = supersedeSlot(content);
        if (slot) { rec.slot = slot.slot; rec.slotValue = slot.value; }
        for (const changed of applySupersede(records, rec)) {
            const residual = residualRecord(changed, changed.slot);
            if (residual) records.push(residual);
        }
        records.push(rec);
    };
    FACTS.forEach((content, i) => add(`f${i}`, content,
        `2027-01-01T00:00:0${i}.000Z`));
    add('c0', '我搬家了，现在住在北京，武汉的房子退掉了。', '2027-01-02T00:00:01.000Z');
    add('c1', '我不喝茉莉花茶了，改喝乌龙茶。', '2027-01-02T00:00:02.000Z');
    return records;
}

// Each question needs at least one injected memory that contains the
// expected answer. Q15/Q16 must inject nothing (the evidence gate).
const CASES = [
    ['我现在住在哪个城市？', [/北京/], [/住在武汉/]],
    ['我以前住在哪个城市？', [/武汉/]],
    ['我怕什么？', [/打雷/]],
    ['我现在喜欢喝什么茶？', [/乌龙茶/]],
    ['我对什么过敏？', [/花生/]],
    ['我的猫叫什么名字？', [/团团/]],
    ['我朋友小王住在哪个城市？', [/广州/]],
    ['小王和我住在同一个城市吗？', [/广州/, /北京/]],
    ['我生日是几月几号？', [/二月十四/]],
    ['我最讨厌吃什么？', [/香菜/]],
    ['我学的是什么专业？', [/计算机专业/]],
    ['我以后想做什么工作？', [/独立开发/]],
    ['我的猫是什么颜色的？', [/橘猫/]],
    ['我早上一般喝什么？', [/茶/]],
    ['量子计算机纠错码原理是什么？', []],
    ['今天股市大盘涨了多少点？', []],
    ['我学校在哪个城市？', [/学校在武汉/]],
    ['我为什么睡不着？', [/打雷/]],
    ['谁对花生过敏？', [/花生/]],
    ['我搬家了吗？搬到哪了？', [/北京/]],
];

test('pressure card — offline injection replay after 1.8.5 recall fixes', async (t) => {
    const records = seed();
    let passed = 0;
    for (let i = 0; i < CASES.length; i++) {
        const [question, must, mustNot = []] = CASES[i];
        await t.test(`${i + 1}. ${question}`, () => {
            const hits = recallFrom(records, question, 5, 0.5);
            if (!must.length) {
                assert.equal(hits.length, 0, `should inject nothing, got ${hits.map(h => h.content).join(' | ')}`);
            }
            for (const expected of must) {
                assert.ok(hits.some(h => expected.test(h.content)),
                    `missing ${expected} in ${hits.map(h => h.content).join(' | ')}`);
            }
            for (const wrong of mustNot) {
                assert.ok(hits.every(h => !wrong.test(h.content)),
                    `injected wrong value ${wrong}`);
            }
            passed++;
        });
    }
    assert.equal(passed, 20);
});
