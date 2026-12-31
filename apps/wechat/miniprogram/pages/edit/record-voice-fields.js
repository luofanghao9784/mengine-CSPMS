"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.voiceChanges = voiceChanges;
exports.rememberChoices = rememberChoices;
// 两端共用同一套回填规则。只补空白或更正上次自动填写且未经手改的值。
function voiceChanges(fields, current, proposed, options) {
    var _a, _b, _c, _d, _e, _f, _g;
    var _h, _j, _k, _l, _m, _o, _p, _q, _r;
    const before = { values: {}, tables: {} };
    const after = { values: {}, tables: {} };
    const { previous, checklist } = options;
    let count = 0;
    // 记录日期始终有默认值，只有服务端从明确的日期指令中提取的值才允许替换它。
    const date = (_a = options.timeEdits) === null || _a === void 0 ? void 0 : _a.recordDate;
    if (date && date !== current.values.recordDate && /^\d{4}-\d{2}-\d{2}$/u.test(date)) {
        const day = new Date(date + "T00:00:00Z");
        if (Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date) {
            before.values.recordDate = (_h = current.values.recordDate) !== null && _h !== void 0 ? _h : "";
            after.values.recordDate = date;
            count++;
        }
    }
    for (const field of fields) {
        const key = field.id;
        if (field.type === "hazard" || key === "projectName" || key === "contractFileId")
            continue;
        if (field.type === "table") {
            const rows = (_j = current.tables[key]) !== null && _j !== void 0 ? _j : [];
            const edits = key === "items" ? options.rowChoices : key === "personnel" ? (_b = options.timeEdits) === null || _b === void 0 ? void 0 : _b.personnelDates : undefined;
            if (edits) {
                // 行号只能定位已有的行，且本人手动维护的列不由语音覆盖。
                const column = key === "items" ? "result" : "validUntil";
                const identity = key === "items" ? "itemName" : "name";
                const next = rows.map((row, i) => {
                    var _a, _b, _c;
                    const value = edits[String(i + 1)];
                    if (value === undefined || value === row[column] || options.touched.has(key + "-" + i + "-" + column))
                        return row;
                    if (column === "result" && value !== "conform" && value !== "nonconform")
                        return row;
                    if (column === "validUntil" && value && !/^\d{4}-\d{2}-\d{2}$/u.test(value))
                        return row;
                    const prior = (_a = previous === null || previous === void 0 ? void 0 : previous.after.tables[key]) === null || _a === void 0 ? void 0 : _a[i];
                    if ((_c = (_b = previous === null || previous === void 0 ? void 0 : previous.before.tables[key]) === null || _b === void 0 ? void 0 : _b[i]) === null || _c === void 0 ? void 0 : _c[column])
                        return row;
                    if (row[column] && ((prior === null || prior === void 0 ? void 0 : prior[column]) !== row[column] || (prior === null || prior === void 0 ? void 0 : prior[identity]) !== row[identity]))
                        return row;
                    if (!value && !row[column])
                        return row;
                    return { ...row, [column]: value };
                });
                if (!next.some((row, i) => row !== rows[i]))
                    continue;
                before.tables[key] = rows;
                after.tables[key] = next;
                count++;
                continue;
            }
            if ((key === "items" || key === "personnel") && ((_c = previous === null || previous === void 0 ? void 0 : previous.before.tables[key]) === null || _c === void 0 ? void 0 : _c.length))
                continue;
            const next = proposed.tables[key];
            if (!next || !next.length)
                continue;
            const unchanged = JSON.stringify(rows) === JSON.stringify(previous === null || previous === void 0 ? void 0 : previous.after.tables[key]);
            if ((rows.length || (previous === null || previous === void 0 ? void 0 : previous.after.tables[key])) && !unchanged)
                continue;
            if (JSON.stringify(rows) === JSON.stringify(next))
                continue;
            before.tables[key] = rows;
            after.tables[key] = next;
        }
        else {
            const value = (_k = current.values[key]) !== null && _k !== void 0 ? _k : "";
            const temporal = field.type === "date" || field.type === "datetime";
            const clear = temporal && ((_e = (_d = options.timeEdits) === null || _d === void 0 ? void 0 : _d.clear) === null || _e === void 0 ? void 0 : _e.includes(key));
            let next = clear ? "" : proposed.values[key];
            if (next === undefined || (!clear && !next.trim()))
                continue;
            if (field.type === "datetime" && value && !clear && ((_g = (_f = options.timeEdits) === null || _f === void 0 ? void 0 : _f.clockOnly) === null || _g === void 0 ? void 0 : _g.includes(key))) {
                next = value.slice(0, 10) + next.slice(10);
            }
            if (field.type === "checklist") {
                const selected = checklist(value, field.items);
                const additions = checklist(next, field.items);
                const original = checklist((_l = previous === null || previous === void 0 ? void 0 : previous.before.values[key]) !== null && _l !== void 0 ? _l : "", field.items);
                const filled = checklist((_m = previous === null || previous === void 0 ? void 0 : previous.after.values[key]) !== null && _m !== void 0 ? _m : "", field.items);
                next = JSON.stringify(selected.map((answer, i) => {
                    var _a;
                    if (options.touched.has(key + "-" + i))
                        return answer;
                    const wasFilled = filled[i] !== original[i];
                    const unchanged = answer === filled[i] && wasFilled;
                    if (wasFilled && !unchanged)
                        return answer;
                    return (!answer || unchanged) ? (_a = additions[i]) !== null && _a !== void 0 ? _a : answer : answer;
                }));
            }
            else {
                if ((temporal || field.type === "boolean" || field.type === "select") && options.touched.has(key))
                    continue;
                const unchanged = value === (previous === null || previous === void 0 ? void 0 : previous.after.values[key]);
                // 用户主动清空也算修改。再次录音时不要把刚删掉的内容补回去。
                if ((previous === null || previous === void 0 ? void 0 : previous.after.values[key]) !== undefined && !unchanged)
                    continue;
                const initial = options.fresh && field.type === "boolean" && !options.touched.has(key)
                    && value === String((_o = field.defaultBoolean) !== null && _o !== void 0 ? _o : true);
                if (value.trim() && !initial && !unchanged)
                    continue;
                if (key === "conclusion" && next === "approved" && current.values.rejectReason)
                    continue;
                if (key === "rejectReason" && ((_p = after.values.conclusion) !== null && _p !== void 0 ? _p : current.values.conclusion) === "approved")
                    continue;
            }
            if (value === next)
                continue;
            before.values[key] = value;
            after.values[key] = next;
        }
        count++;
    }
    // 也要核对另一端已手填或上一轮填入的时间，不能只比较同一段语音。
    for (const [first, last] of [["startAt", "endAt"], ["startTime", "endTime"], ["sampledAt", "sentAt"],
        ["entryDate", "exitDate"], ["entryDate", "nextCheckDate"], ["checkDate", "replyDate"], ["claimDate", "approvalDate"]]) {
        const a = (_q = after.values[first]) !== null && _q !== void 0 ? _q : current.values[first];
        const b = (_r = after.values[last]) !== null && _r !== void 0 ? _r : current.values[last];
        if (!a || !b || a <= b)
            continue;
        for (const key of [first, last]) {
            if (after.values[key] === undefined)
                continue;
            delete before.values[key];
            delete after.values[key];
            count--;
        }
    }
    return { before, after, count };
}
// 追加口述时保留更早的自动选择，用户手动改过的答案仍由 touched 保护。
function rememberChoices(previous, patch) {
    if (!previous)
        return patch;
    return {
        count: patch.count,
        before: {
            values: { ...patch.before.values, ...previous.before.values },
            tables: { ...patch.before.tables, ...previous.before.tables },
        },
        after: {
            values: { ...previous.after.values, ...patch.after.values },
            tables: { ...previous.after.tables, ...patch.after.tables },
        },
    };
}
