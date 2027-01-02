import test from 'node:test';
import assert from 'node:assert/strict';
import {
    supersedeSlot,
    recallFrom,
    normalizeSettings,
    prepareImportRecords,
    reviveAfterDelete,
    filterByScope,
    isFollowUpQuery,
    followUpQueries,
    recallWithFollowUps,
    residualRecord,
} from '../index.js';

test('supersedeSlot recognises time adverbs after the subject', () => {
    for (const phrase of [
        '我上周搬到北京', '我上个月搬到北京', '我最近搬到北京',
        '我搬家了，现在住在北京', '我现在住在北京',
    ]) {
        assert.deepEqual(supersedeSlot(phrase),
            { slot: 'residence', value: '北京' }, phrase);
    }
    assert.deepEqual(supersedeSlot('我上周入职了腾讯'),
        { slot: 'employer', value: '腾讯' });
});

test('supersedeSlot keeps other people and hypotheticals out', () => {
    assert.equal(supersedeSlot('我朋友上周搬到北京'), null);
    assert.equal(supersedeSlot('我朋友搬家了，现在住在广州'), null);
    assert.equal(supersedeSlot('我打算以后搬到北京'), null);
});

test('recallFrom returns a strong match and gates unrelated questions', () => {
    const records = [
        { id: 'a', content: '我对花生过敏，闻到花生酱都会不舒服。' },
    ];
    const hits = recallFrom(records, '我对什么过敏？', 5, 0.5);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].id, 'a');
    assert.deepEqual(recallFrom(records, '今天天气怎么样', 5, 0.5), []);
});

test('normalizeSettings defaults to local mode and keeps a saved token', () => {
    assert.equal(normalizeSettings(undefined, undefined).mode, 'local');
    // New installs are per-chat by default; old settings keep the
    // historical shared-by-character behaviour.
    assert.equal(normalizeSettings(undefined, undefined).scope, 'chat');
    assert.equal(normalizeSettings({}, undefined).scope, 'chat');
    assert.equal(normalizeSettings({ recallLimit: 7 }, undefined).scope, 'character');
    assert.equal(normalizeSettings({ scope: 'bogus' }, undefined).scope, 'character');
    assert.equal(normalizeSettings({ scope: 'chat' }, undefined).scope, 'chat');
    const legacy = normalizeSettings(undefined, { backendToken: 'legacy-token' });
    assert.equal(legacy.token, 'legacy-token');
    assert.equal(legacy.mode, 'bridge');
    assert.equal(legacy.backendToken, undefined);
    assert.equal(legacy.scope, 'character');
});

test('prepareImportRecords keeps correction state, slot and provenance', () => {
    const exported = [
        {
            id: 'kc_old', content: '我住在武汉', layer: 'fact',
            slot: 'residence', slotValue: '武汉', superseded_by: 'kc_new',
            created_at: '2027-01-01T00:00:00.000Z', speaker: '我',
            is_user: true, importance: 0.5, emotions: ['calm'],
        },
        {
            id: 'kc_new', content: '我搬家了，现在住在北京', layer: 'fact',
            slot: 'residence', slotValue: '北京', superseded_by: null,
            created_at: '2027-01-02T00:00:00.000Z', speaker: '我',
            is_user: true, importance: 0.5, emotions: ['calm'],
        },
    ];
    const records = prepareImportRecords(exported, 'char:alice');
    assert.equal(records.length, 2);
    const old = records.find(r => r.id === 'kc_old');
    const cur = records.find(r => r.id === 'kc_new');
    assert.equal(old.superseded_by, 'kc_new');
    assert.equal(old.slot, 'residence');
    assert.equal(old.slotValue, '武汉');
    assert.equal(cur.superseded_by, null);
    assert.equal(cur.characterKey, 'char:alice');
    assert.equal(cur.speaker, '我');
    // recallFrom must still exclude the corrected-away value.
    const hits = recallFrom(records, '我现在住在哪里', 5, 0.5);
    assert.ok(hits.length >= 1);
    assert.ok(hits.every(h => h.id !== 'kc_old'));
});

test('prepareImportRecords accepts Lite ids and drops dangling links', () => {
    const records = prepareImportRecords([
        { id: 'a1b2c3d4e5f60718', content: '我住在北京', layer: 'fact',
          superseded_by: 'missing' },
        { id: 'z9', content: '我住在上海', layer: 'fact',
          superseded_by: 'z9' },
    ], 'char:alice');
    assert.equal(records.length, 2);
    assert.ok(records.some(r => r.id === 'a1b2c3d4e5f60718'));
    assert.equal(records.find(r => r.id === 'a1b2c3d4e5f60718').superseded_by, null);
    assert.equal(records.find(r => r.id === 'z9').superseded_by, null);
});

test('prepareImportRecords dedupes ids, filters emotions and defaults', () => {
    const records = prepareImportRecords([
        { id: 'x', content: '第一版', emotions: ['joy', 'not-an-emotion'] },
        { id: 'x', content: '第二版' },
    ], 'char:alice');
    assert.equal(records.length, 1);
    assert.equal(records[0].content, '第二版');
    assert.equal(records[0].layer, 'episode');
    assert.equal(records[0].importance, 0.5);
    assert.equal(records[0].characterKey, 'char:alice');
});

test('reviveAfterDelete un-retires only the records the deleted one retired', () => {
    const rows = [
        { id: 'a', superseded_by: 'b' },
        { id: 'b', superseded_by: 'c' },
        { id: 'c', superseded_by: null },
        { id: 'd', superseded_by: 'b' },
    ];
    const changed = reviveAfterDelete(rows, ['b']);
    assert.deepEqual(changed.map(r => r.id).sort(), ['a', 'd']);
    assert.equal(rows[0].superseded_by, null);
    assert.equal(rows[3].superseded_by, null);
    assert.equal(rows[1].superseded_by, 'c');
});

test('filterByScope limits recall to the current chat only in chat mode', () => {
    const rows = [
        { id: 'a', chatId: 'chat-1' },
        { id: 'b', chatId: 'chat-2' },
        { id: 'c', chatId: null },
    ];
    assert.equal(filterByScope(rows, 'character', 'chat-1').length, 3);
    assert.deepEqual(filterByScope(rows, 'chat', 'chat-1').map(r => r.id), ['a']);
    assert.deepEqual(filterByScope(rows, 'chat', null).map(r => r.id), ['c']);
    assert.deepEqual(filterByScope(rows, 'chat', 'chat-2').map(r => r.id), ['b']);
});

test('prepareImportRecords restores chatId or falls back to the current chat', () => {
    const records = prepareImportRecords([
        { id: 'a', content: 'x', chatId: 'chat-1' },
        { id: 'b', content: 'y', chatId: null },
    ], 'char:alice', 'chat-current');
    assert.equal(records.find(r => r.id === 'a').chatId, 'chat-1');
    assert.equal(records.find(r => r.id === 'b').chatId, 'chat-current');
});

test('follow-ups use the previous user message, normal questions do not', () => {
    const records = [
        { id: 'cat', content: '我养了一只橘猫，名字叫团团，特别粘人。' },
        { id: 'tea', content: '我最喜欢喝茉莉花茶，每天早上都要泡一杯。' },
    ];
    const chat = [
        { is_user: true, mes: '我养了一只橘猫，名字叫团团，特别粘人。' },
        { is_user: false, mes: '好可爱的名字！' },
        { is_user: true, mes: '然后呢？' },
    ];
    for (const q of ['继续', '继续吧', '然后呢？', '还有呢', 'tell me more', '']) {
        assert.equal(isFollowUpQuery(q), true, q);
    }
    assert.equal(isFollowUpQuery('我的猫叫什么名字？'), false);
    assert.equal(isFollowUpQuery('今天天气怎么样？'), false);
    assert.deepEqual(followUpQueries('然后呢？', chat),
        ['然后呢？', '我养了一只橘猫，名字叫团团，特别粘人。']);
    assert.deepEqual(followUpQueries('今天天气怎么样？', chat), ['今天天气怎么样？']);
    const hits = recallWithFollowUps(records, '然后呢？', chat, 5, 0.5);
    assert.ok(hits.some(h => h.id === 'cat'));
    assert.deepEqual(recallWithFollowUps(records, '今天天气怎么样？', chat), []);
});

test('colour question matches a colour inside the noun (橘猫)', () => {
    const records = [{ id: 'cat', content: '我养了一只橘猫，名字叫团团，特别粘人。' }];
    const hits = recallFrom(records, '我的猫是什么颜色的？', 5, 0.5);
    assert.ok(hits.some(h => h.id === 'cat'));
});

test('a very long question matching only 计算机 is gated out', () => {
    const records = [{ id: 'cs', content: '我学的是计算机专业，以后想做独立开发。' }];
    assert.deepEqual(recallFrom(records, '量子计算机纠错码原理是什么？', 5, 0.5), []);
    // The shorter, on-topic questions still match.
    assert.ok(recallFrom(records, '我学的是什么专业？', 5, 0.5).length);
});

test('a corrected sentence keeps its unrelated clause as a residual', () => {
    const old = {
        id: 'home', characterKey: 'char:a', speaker: 'User', chatId: 'c1',
        content: '我现在住在武汉，学校在武汉这边。', layer: 'fact',
        slot: 'residence', slotValue: '武汉', superseded_by: null,
    };
    const residual = residualRecord(old);
    assert.ok(residual);
    assert.equal(residual.content, '学校在武汉这边。');
    assert.equal(residual.slot, null);
    assert.equal(residual.slotValue, null);
    assert.equal(residual.derived_from, 'home');
    assert.notEqual(residual.id, old.id);
    // The residual answers the school-city question even after the home
    // record has been marked superseded.
    const hits = recallFrom([residual], '我学校在哪个城市？', 5, 0.5);
    assert.ok(hits.some(h => h.id === residual.id));
    // A single-clause slot statement has no leftover fact.
    assert.equal(residualRecord({ ...old, content: '我住在武汉。', slotValue: '武汉' }), null);
});
