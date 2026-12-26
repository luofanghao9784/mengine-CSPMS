// CSPMS 电脑端每日记录目录、字段、校验及岚云 UI v2.1.0 格式化方法。
Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
function toNum(v) {
	if (v === null || v === void 0 || v === "") return null;
	const text = String(v).trim().replace(/^(-?)[¥￥]\s*/, "$1");
	if (!text || text === "-" || text === "+") return null;
	if (/[,，]/.test(text) && !/^[+-]?\d{1,3}([,，]\d{3})+(\.\d+)?$/.test(text)) return null;
	const n = typeof v === "number" ? v : Number(text.replace(/[,，]/g, ""));
	return Number.isFinite(n) ? n : null;
}
function group(n, decimals) {
	return n.toLocaleString("en-US", {
		minimumFractionDigits: decimals,
		maximumFractionDigits: decimals
	});
}
/** 普通数量：千分位。formatNumber(1240) → "1,240" */
function formatNumber(v, { decimals = 0, signed } = {}) {
	const n = toNum(v);
	if (n === null) return "—";
	const s = group(Math.abs(n), decimals);
	return (n < 0 ? "-" : signed && n > 0 ? "+" : "") + s;
}
/** 金额：¥ + 千分位 + 两位小数；负数写成 -¥1,200.00。formatMoney(537200, { unit: 'wan' }) → "¥53.72 万" */
function formatMoney(v, { unit = "yuan", decimals, symbol = true, signed } = {}) {
	const n = toNum(v);
	if (n === null) return "—";
	const wan = unit === "wan" || unit === "auto" && Math.abs(n) >= 1e5;
	const body = group(Math.abs(wan ? n / 1e4 : n), decimals !== null && decimals !== void 0 ? decimals : 2);
	return `${n < 0 ? "-" : signed && n > 0 ? "+" : ""}${symbol ? "¥" : ""}${body}${wan ? " 万" : ""}`;
}
/** 百分比：formatPercent(0.924) → "92.4%" */
function formatPercent(v, { decimals = 1, ratio = true, signed } = {}) {
	const n = toNum(v);
	if (n === null) return "—";
	return formatNumber(ratio ? n * 100 : n, {
		decimals,
		signed
	}) + "%";
}
function calendarDate(y, m, d) {
	const date = /* @__PURE__ */ new Date(0);
	date.setHours(0, 0, 0, 0);
	date.setFullYear(y, m, d);
	return date.getFullYear() === y && date.getMonth() === m && date.getDate() === d ? date : null;
}
function toDate(v) {
	if (v === null || v === void 0 || v === "") return null;
	if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
	if (typeof v === "object") return calendarDate(v.y, v.m, v.d);
	if (typeof v === "string") {
		const parts = /^(\d{4})-(\d{1,2})-(\d{1,2})(?=$|[T ])/i.exec(v.trim());
		if (parts) {
			const date = calendarDate(+parts[1], +parts[2] - 1, +parts[3]);
			if (!date || parts[0] === v.trim()) return date;
		}
	}
	const d = new Date(v);
	return Number.isNaN(d.getTime()) ? null : d;
}
const p2 = (n) => String(n).padStart(2, "0");
/**
* 日期：date 2026-12-16 · datetime 2026-12-16 14:30 · time 14:30 · month 2026-12。
* 不写成 2026/12/16 或 12月16日
*/
function formatDate(v, style = "date") {
	const d = toDate(v);
	if (!d) return "—";
	const date = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
	const time = `${p2(d.getHours())}:${p2(d.getMinutes())}`;
	return style === "date" ? date : style === "time" ? time : style === "month" ? date.slice(0, 7) : `${date} ${time}`;
}
//#endregion
//#region screens/desktop/catalog-groups/construction.ts
const TEXT_LIMIT$11 = 500;
const LABOR_COLUMNS = [{
	id: "type",
	label: "类型",
	type: "text",
	required: true,
	maxLength: TEXT_LIMIT$11
}, {
	id: "count",
	label: "数量",
	type: "integer",
	required: true,
	min: 0,
	max: 9999
}];
const constructionGroup = {
	code: "construction",
	label: "施工情况",
	enabled: true,
	subTypes: [
		{
			code: "environment",
			label: "施工环境情况",
			fields: [{
				id: "weatherOk",
				label: "天气状况良好，不影响施工",
				type: "boolean",
				required: true,
				defaultBoolean: true
			}, {
				id: "impactReason",
				label: "影响原因",
				type: "textarea",
				required: false,
				maxLength: TEXT_LIMIT$11,
				placeholder: "天气影响施工时填写，如：降雨导致停工"
			}],
			validate: (content) => {
				var _content$impactReason;
				return content["weatherOk"] === false && String((_content$impactReason = content["impactReason"]) !== null && _content$impactReason !== void 0 ? _content$impactReason : "").trim().length === 0 ? "天气影响施工时必须填写影响原因" : null;
			}
		},
		{
			code: "progress",
			label: "工程施工进展情况",
			fields: [
				{
					id: "constructionPart",
					label: "施工部位",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$11,
					placeholder: "如：3# 楼 5 层"
				},
				{
					id: "workName",
					label: "工作名称",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$11,
					placeholder: "如：主体结构钢筋绑扎"
				},
				{
					id: "progressDescription",
					label: "形象进度",
					type: "textarea",
					required: true,
					maxLength: TEXT_LIMIT$11,
					placeholder: "如：混凝土浇筑完成 60%"
				},
				{
					id: "labor",
					label: "管理人员及劳动力",
					type: "table",
					required: false,
					addLabel: "添加劳动力",
					columns: LABOR_COLUMNS,
					maxRows: 20
				},
				{
					id: "machines",
					label: "施工机械设备",
					type: "table",
					required: false,
					addLabel: "添加机械设备",
					columns: LABOR_COLUMNS,
					maxRows: 20
				}
			]
		},
		{
			code: "safety",
			label: "施工现场安全生产状况",
			fields: [
				{
					id: "safetyPart",
					label: "安全施工部位",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$11,
					placeholder: "如：3# 楼 5 层"
				},
				{
					id: "workName",
					label: "工作名称",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$11,
					placeholder: "如：临边防护检查"
				},
				{
					id: "safetyManagerPresent",
					label: "安全管理人员到岗",
					type: "boolean",
					required: true,
					defaultBoolean: true
				},
				{
					id: "specialWorkerQualified",
					label: "特种作业人员资格符合",
					type: "boolean",
					required: true,
					defaultBoolean: true
				},
				{
					id: "safetyBriefingDone",
					label: "安全技术交底已做",
					type: "boolean",
					required: true,
					defaultBoolean: true
				},
				{
					id: "otherEvaluation",
					label: "其他评价",
					type: "textarea",
					required: true,
					maxLength: TEXT_LIMIT$11,
					placeholder: "如：现场安全防护到位"
				}
			]
		}
	]
};
//#endregion
//#region screens/desktop/catalog-groups/check.ts
const TEXT_LIMIT$10 = 500;
const LONG_TEXT_LIMIT$9 = 2e3;
const CHECK_CATEGORY_OPTIONS = [{
	value: "quality",
	label: "质量类"
}, {
	value: "safety",
	label: "安全类"
}];
const PROBLEM_COLUMNS = [
	{
		id: "description",
		label: "问题描述",
		type: "textarea",
		required: true,
		maxLength: LONG_TEXT_LIMIT$9
	},
	{
		id: "requirement",
		label: "整改要求",
		type: "textarea",
		required: true,
		maxLength: TEXT_LIMIT$10
	},
	{
		id: "responsibleUnit",
		label: "责任单位",
		type: "text",
		required: true,
		maxLength: TEXT_LIMIT$10
	}
];
const replyDateRule = (content) => {
	var _content$checkDate, _content$replyDate;
	const checkDate = String((_content$checkDate = content["checkDate"]) !== null && _content$checkDate !== void 0 ? _content$checkDate : "");
	const replyDate = String((_content$replyDate = content["replyDate"]) !== null && _content$replyDate !== void 0 ? _content$replyDate : "");
	return checkDate.length > 0 && replyDate.length > 0 && replyDate < checkDate ? "回复日期不得早于检查日期" : null;
};
const PERIOD_FIELDS = [
	{
		id: "topic",
		label: "检查主题",
		type: "text",
		required: true,
		maxLength: TEXT_LIMIT$10,
		placeholder: "填写检查主题"
	},
	{
		id: "organizer",
		label: "组织检查单位",
		type: "text",
		required: true,
		maxLength: TEXT_LIMIT$10,
		placeholder: "填写组织检查单位"
	},
	{
		id: "checkUnit",
		label: "检查单位",
		type: "text",
		required: false,
		maxLength: TEXT_LIMIT$10,
		placeholder: "填写检查单位"
	},
	{
		id: "inspectors",
		label: "检查人员",
		type: "text",
		required: false,
		maxLength: TEXT_LIMIT$10,
		placeholder: "填写姓名，多人用顿号分隔"
	},
	{
		id: "checkDate",
		label: "检查日期",
		type: "date",
		required: true
	},
	{
		id: "problems",
		label: "检查问题",
		type: "table",
		required: true,
		addLabel: "添加问题",
		maxRows: 20,
		columns: PROBLEM_COLUMNS
	},
	{
		id: "replyDate",
		label: "回复日期",
		type: "date",
		required: false
	},
	{
		id: "handling",
		label: "处理情况",
		type: "textarea",
		required: false,
		maxLength: TEXT_LIMIT$10,
		placeholder: "填写处理情况"
	}
];
const EXTERNAL_UPLOADS = [{
	code: "external_check_record",
	label: "上传外部检查记录",
	kind: "image",
	max: Number.POSITIVE_INFINITY
}, {
	code: "sign_in_photos",
	label: "上传检查签到表及人员照片",
	kind: "image",
	max: Number.POSITIVE_INFINITY
}];
const MIGRANT_WORKER_UPLOADS = [
	{
		code: "real_name_roster",
		label: "上传农民工实名制花名册",
		kind: "file",
		max: 3
	},
	{
		code: "attendance_record",
		label: "上传实名制通道打卡记录",
		kind: "file",
		max: 3
	},
	{
		code: "spot_check_form",
		label: "上传农民工现场抽查表",
		kind: "file",
		max: 3
	},
	{
		code: "other_check_record",
		label: "上传其他检查记录",
		kind: "file",
		max: 3
	}
];
const checkGroup = {
	code: "check",
	label: "检查",
	enabled: true,
	subTypes: [
		{
			code: "periodic",
			label: "周期检查",
			fields: PERIOD_FIELDS,
			validate: replyDateRule,
			tail: {
				noticeForm: true,
				files: false,
				images: true,
				watermark: true
			}
		},
		{
			code: "special",
			label: "专项检查",
			fields: [{
				id: "category",
				label: "类别",
				type: "select",
				required: true,
				options: CHECK_CATEGORY_OPTIONS
			}, ...PERIOD_FIELDS],
			validate: replyDateRule,
			tail: {
				noticeForm: true,
				files: false,
				images: true,
				watermark: true
			}
		},
		{
			code: "external",
			label: "外部检查",
			fields: [
				{
					id: "reason",
					label: "检查事由",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$10,
					placeholder: "填写检查事由"
				},
				{
					id: "category",
					label: "类别",
					type: "select",
					required: true,
					options: CHECK_CATEGORY_OPTIONS
				},
				{
					id: "checkUnit",
					label: "检查单位",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$10,
					placeholder: "填写检查单位"
				},
				{
					id: "checkDate",
					label: "检查日期",
					type: "date",
					required: true
				},
				{
					id: "record",
					label: "外部检查记录",
					type: "textarea",
					required: false,
					maxLength: LONG_TEXT_LIMIT$9,
					placeholder: "填写检查内容及问题"
				},
				{
					id: "replyDate",
					label: "回复日期",
					type: "date",
					required: false
				},
				{
					id: "handling",
					label: "处理情况",
					type: "textarea",
					required: false,
					maxLength: TEXT_LIMIT$10,
					placeholder: "填写处理情况"
				}
			],
			validate: replyDateRule,
			tail: {
				noticeForm: true,
				files: false,
				images: false,
				watermark: true
			},
			uploads: EXTERNAL_UPLOADS
		},
		{
			code: "migrant_worker",
			label: "农民工专项检查",
			fields: [
				{
					id: "inspector",
					label: "检查人",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$10,
					placeholder: "填写姓名"
				},
				{
					id: "checkDate",
					label: "检查日期",
					type: "date",
					required: true
				},
				{
					id: "content",
					label: "检查内容",
					type: "textarea",
					required: true,
					maxLength: LONG_TEXT_LIMIT$9,
					placeholder: "填写检查内容"
				},
				{
					id: "issues",
					label: "存在问题及处理情况",
					type: "textarea",
					required: false,
					maxLength: LONG_TEXT_LIMIT$9,
					placeholder: "填写存在问题及处理情况"
				},
				{
					id: "replied",
					label: "检查记录是否回复",
					type: "boolean",
					required: true,
					defaultBoolean: false
				}
			],
			tail: {
				noticeForm: false,
				files: false,
				images: false,
				watermark: false
			},
			uploads: MIGRANT_WORKER_UPLOADS
		}
	]
};
//#endregion
//#region screens/desktop/catalog-groups/document.ts
const TEXT_LIMIT$9 = 500;
const LONG_TEXT_LIMIT$8 = 2e3;
const issuerField = {
	id: "issuer",
	label: "发文单位",
	type: "text",
	required: true,
	maxLength: TEXT_LIMIT$9,
	placeholder: "如：某监理单位"
};
const recipientField = {
	id: "recipient",
	label: "发文对象",
	type: "text",
	required: true,
	maxLength: TEXT_LIMIT$9,
	placeholder: "如：某施工单位"
};
const notesField = {
	id: "notes",
	label: "注意事项",
	type: "textarea",
	required: false,
	maxLength: TEXT_LIMIT$9,
	placeholder: "填写注意事项"
};
const documentGroup = {
	code: "document",
	label: "工程单据",
	enabled: true,
	subTypes: [
		{
			code: "contact_sheet",
			label: "工作联系单",
			fields: [
				issuerField,
				recipientField,
				{
					id: "cc",
					label: "抄送单位",
					type: "text",
					required: false,
					maxLength: TEXT_LIMIT$9,
					placeholder: "填写抄送单位"
				},
				{
					id: "subject",
					label: "事由",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$9,
					placeholder: "填写工作联系事由"
				},
				{
					id: "content",
					label: "内容",
					type: "textarea",
					required: true,
					maxLength: LONG_TEXT_LIMIT$8,
					placeholder: "填写工作联系单内容"
				},
				notesField,
				{
					id: "replyRequired",
					label: "是否需要回复",
					type: "boolean",
					required: false
				},
				{
					id: "replied",
					label: "检查记录是否回复",
					type: "boolean",
					required: true,
					defaultBoolean: false
				},
				{
					id: "replyStatus",
					label: "回复情况",
					type: "textarea",
					required: false,
					maxLength: TEXT_LIMIT$9,
					placeholder: "填写回复情况"
				}
			]
		},
		{
			code: "design_change",
			label: "设计变更通知单",
			fields: [
				issuerField,
				recipientField,
				{
					id: "subject",
					label: "变更事由",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$9,
					placeholder: "填写变更事由"
				},
				{
					id: "content",
					label: "变更内容",
					type: "textarea",
					required: true,
					maxLength: LONG_TEXT_LIMIT$8,
					placeholder: "填写设计变更内容"
				},
				{
					id: "amount",
					label: "涉及金额（元）",
					type: "decimal",
					required: false,
					currency: true
				},
				notesField
			]
		},
		{
			code: "site_visa",
			label: "工程签证",
			fields: [
				{
					id: "visaParty",
					label: "签证人员（单位）",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$9,
					placeholder: "填写签证人员及单位"
				},
				{
					id: "part",
					label: "部位",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$9,
					placeholder: "如：3# 楼主体结构"
				},
				{
					id: "content",
					label: "签证内容",
					type: "textarea",
					required: true,
					maxLength: LONG_TEXT_LIMIT$8,
					placeholder: "填写签证内容"
				},
				{
					id: "quantityOrAmount",
					label: "涉及工程量或金额",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$9,
					placeholder: "如：C30 混凝土 12 立方米"
				}
			]
		},
		{
			code: "price_inquiry",
			label: "询价工作",
			fields: [
				{
					id: "department",
					label: "组织询价部门",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$9,
					placeholder: "填写组织询价部门"
				},
				{
					id: "inquirers",
					label: "询价人员（单位）",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$9,
					placeholder: "填写询价人员及单位"
				},
				{
					id: "content",
					label: "询价内容",
					type: "textarea",
					required: true,
					maxLength: LONG_TEXT_LIMIT$8,
					placeholder: "填写询价内容"
				},
				{
					id: "method",
					label: "询价手段",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$9,
					placeholder: "填写询价手段"
				},
				{
					id: "confirmedPrice",
					label: "确认价格（元）",
					type: "decimal",
					required: false,
					currency: true
				}
			]
		}
	]
};
//#endregion
//#region screens/desktop/hazard-check-items.ts
const HAZARD_INSPECTION_ITEMS = [
	{
		title: "是否已具备必要的合格专项勘察设计文件",
		options: [
			"具备",
			"不具备",
			"本专项工程不涉及"
		]
	},
	{
		title: "专项施工方案完善情况；方案技术交底、安全交底完成情况",
		options: ["已完善", "未完善"]
	},
	{
		title: "安全管理人员现场履职情况（巡查、指挥、旁站等工作）",
		options: [
			"在岗履职",
			"履职较差",
			"未在岗"
		]
	},
	{
		title: "班前安全交底活动开展情况（现场安全状况、安全施工注意事项等）",
		options: ["已交底", "未见交底"]
	},
	{
		title: "抽查特种作业人员持证上岗情况",
		options: ["未发现违规", "有不符情形"]
	},
	{
		title: "施工人员安全防护措施是否正常执行落实、有无违章作业情形",
		options: ["未见异常", "未遵守纪律"]
	},
	{
		title: "周边环境、天气情况等对施工部位的影响情况",
		options: [
			"无影响",
			"影响不大",
			"条件恶劣"
		]
	},
	{
		title: "施工活动对周边影响程度",
		options: ["可控范围", "影响较大"]
	},
	{
		title: "应验收的上一道工序验收情况",
		options: ["已验收", "未验收"]
	},
	{
		title: "施工中所使用主要工程材料及安全措施材料的进场检查验收情况",
		options: ["已检查验收", "未检查验收"]
	},
	{
		title: "施工机械设备进场、安装、拆卸等验收情况",
		options: ["已检查验收通过", "未通知验收，已投入使用"]
	},
	{
		title: "施工机械设备安全运行状况及操作情况",
		options: ["未见明显异常", "非正常使用"]
	},
	{
		title: "现场施工（施工顺序、施工工艺、交叉作业、安全防护、防高坠措施等）与方案设计的符合情况，有无违背强制规范标准要求",
		options: ["未发现不符情形", "存在不符情况"]
	},
	{
		title: "事故隐患、突发情况的应急措施",
		options: ["有预案", "无准备"]
	},
	{
		title: "应监测部位是否已采取监测手段并能预警",
		options: ["按时开展", "未开展"]
	},
	{
		title: "已要求整改事项的整改情况",
		options: [
			"已整改完成",
			"正在整改",
			"未整改"
		]
	}
];
//#endregion
//#region screens/desktop/catalog-groups/inspection.ts
const TEXT_LIMIT$8 = 500;
const LONG_TEXT_LIMIT$7 = 2e3;
const inspectionGroup = {
	code: "inspection",
	label: "巡视检查",
	enabled: true,
	subTypes: [
		{
			code: "quality",
			label: "质量巡视",
			fields: [
				{
					id: "inspectionPart",
					label: "巡查部位",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$8,
					placeholder: "如：3# 楼 5 层"
				},
				{
					id: "workName",
					label: "施工工作名称",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$8,
					placeholder: "如：主体结构钢筋绑扎"
				},
				{
					id: "inspectionContent",
					label: "主要巡查内容",
					type: "textarea",
					required: true,
					maxLength: LONG_TEXT_LIMIT$7,
					placeholder: "如：检查钢筋间距与保护层"
				},
				{
					id: "issues",
					label: "存在问题及处理情况",
					type: "textarea",
					required: true,
					maxLength: LONG_TEXT_LIMIT$7,
					placeholder: "如：一处保护层偏小，已要求整改"
				},
				{
					id: "rectification",
					label: "整改要求",
					type: "textarea",
					required: true,
					maxLength: TEXT_LIMIT$8,
					placeholder: "如：复查并留存照片"
				},
				{
					id: "reminderTime",
					label: "提醒时间设置",
					type: "datetime",
					required: false
				}
			]
		},
		{
			code: "safety",
			label: "安全巡视",
			fields: [
				{
					id: "inspectionPart",
					label: "巡查部位",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$8,
					placeholder: "如：3# 楼 5 层"
				},
				{
					id: "workName",
					label: "施工工作名称",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$8,
					placeholder: "如：临边作业"
				},
				{
					id: "inspectionContent",
					label: "主要巡查内容",
					type: "textarea",
					required: true,
					maxLength: LONG_TEXT_LIMIT$7,
					placeholder: "如：检查临边防护与安全帽佩戴"
				},
				{
					id: "issues",
					label: "存在问题及处理情况",
					type: "textarea",
					required: true,
					maxLength: LONG_TEXT_LIMIT$7,
					placeholder: "如：一处防护缺失，已当场整改"
				},
				{
					id: "rectification",
					label: "整改要求",
					type: "textarea",
					required: true,
					maxLength: TEXT_LIMIT$8,
					placeholder: "如：复查防护恢复情况"
				},
				{
					id: "reminderTime",
					label: "提醒时间设置",
					type: "datetime",
					required: false
				}
			]
		},
		{
			code: "hazard",
			label: "危大巡视",
			fields: [
				{
					id: "hazardId",
					label: "危大工程",
					type: "hazard",
					required: true
				},
				{
					id: "part",
					label: "巡视检查部位",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$8,
					placeholder: "如：3# 楼 5 层"
				},
				{
					id: "constructionUnit",
					label: "施工单位",
					type: "text",
					required: false,
					maxLength: TEXT_LIMIT$8,
					placeholder: "填写或选择施工单位"
				},
				{
					id: "monitoringPersonnel",
					label: "巡视检查人员",
					type: "text",
					required: false,
					maxLength: TEXT_LIMIT$8,
					placeholder: "填写姓名"
				},
				{
					id: "inspectionItems",
					label: "巡视检查情况",
					type: "checklist",
					required: false,
					items: HAZARD_INSPECTION_ITEMS
				},
				{
					id: "otherSituation",
					label: "其他评价",
					type: "textarea",
					required: false,
					maxLength: LONG_TEXT_LIMIT$7,
					placeholder: "填写其他评价"
				},
				{
					id: "problemHandle",
					label: "存在问题及处理情况",
					type: "textarea",
					required: false,
					maxLength: LONG_TEXT_LIMIT$7,
					placeholder: "填写存在问题及处理情况"
				},
				{
					id: "rectificationRequirements",
					label: "整改要求",
					type: "textarea",
					required: false,
					maxLength: TEXT_LIMIT$8,
					placeholder: "填写整改要求"
				}
			]
		}
	]
};
//#endregion
//#region screens/desktop/catalog-groups/material-inspection.ts
const TEXT_LIMIT$7 = 500;
const materialInspectionGroup = {
	code: "material_inspection",
	label: "报验记录",
	enabled: true,
	subTypes: [{
		code: "entry",
		label: "材料、构配件、设备报验",
		tail: {
			noticeForm: true,
			files: true,
			images: false,
			watermark: true
		},
		fields: [
			{
				id: "category",
				label: "类型",
				type: "select",
				required: true,
				options: [
					{
						value: "material",
						label: "材料"
					},
					{
						value: "component",
						label: "构配件"
					},
					{
						value: "equipment",
						label: "设备"
					}
				]
			},
			{
				id: "name",
				label: "名称",
				type: "text",
				required: true,
				maxLength: TEXT_LIMIT$7,
				placeholder: "如：钢筋"
			},
			{
				id: "usagePart",
				label: "使用部位",
				type: "text",
				required: true,
				maxLength: TEXT_LIMIT$7,
				placeholder: "如：3# 楼 5 层"
			},
			{
				id: "specification",
				label: "规格（型号）",
				type: "text",
				required: false,
				maxLength: TEXT_LIMIT$7,
				placeholder: "如：HRB400E φ20"
			},
			{
				id: "quantity",
				label: "数量",
				type: "decimal",
				required: true
			},
			{
				id: "unit",
				label: "单位",
				type: "text",
				required: true,
				maxLength: 20,
				placeholder: "如：吨"
			},
			{
				id: "manufacturer",
				label: "生产厂家",
				type: "text",
				required: false,
				maxLength: TEXT_LIMIT$7,
				placeholder: "如：某钢厂"
			},
			{
				id: "designRequirement",
				label: "设计要求",
				type: "textarea",
				required: false,
				maxLength: TEXT_LIMIT$7,
				placeholder: "如：符合设计图纸与规范要求"
			},
			{
				id: "meetsDesign",
				label: "是否满足设计要求",
				type: "boolean",
				required: true,
				defaultBoolean: true
			},
			{
				id: "entryApproved",
				label: "是否同意进场",
				type: "boolean",
				required: true,
				defaultBoolean: true
			},
			{
				id: "acceptor",
				label: "监理验收人",
				type: "text",
				required: true,
				maxLength: TEXT_LIMIT$7,
				placeholder: "填写姓名"
			},
			{
				id: "acceptedAt",
				label: "验收时间",
				type: "datetime",
				required: true
			}
		]
	}]
};
//#endregion
//#region screens/desktop/catalog-groups/other.ts
const TEXT_LIMIT$6 = 500;
const LONG_TEXT_LIMIT$6 = 2e3;
const otherGroup = {
	code: "other",
	label: "其他/工作记录及总结",
	enabled: true,
	subTypes: [{
		code: "other",
		label: "其他",
		fields: [
			{
				id: "unit",
				label: "单位",
				type: "text",
				required: true,
				maxLength: TEXT_LIMIT$6,
				placeholder: "填写单位"
			},
			{
				id: "person",
				label: "人员",
				type: "text",
				required: true,
				maxLength: TEXT_LIMIT$6,
				placeholder: "填写人员"
			},
			{
				id: "content",
				label: "内容",
				type: "textarea",
				required: true,
				maxLength: LONG_TEXT_LIMIT$6,
				placeholder: "填写记录内容"
			}
		]
	}, {
		code: "summary",
		label: "总结",
		tail: {
			noticeForm: false,
			files: true,
			images: true,
			watermark: true
		},
		fields: [
			{
				id: "projectName",
				label: "项目名",
				type: "text",
				required: true,
				maxLength: TEXT_LIMIT$6,
				placeholder: "填写项目名"
			},
			{
				id: "agency",
				label: "项目监理机构",
				type: "text",
				required: true,
				maxLength: TEXT_LIMIT$6,
				placeholder: "填写项目监理机构"
			},
			{
				id: "contractPerformance",
				label: "建设工程监理合同履约情况",
				type: "textarea",
				required: true,
				maxLength: LONG_TEXT_LIMIT$6,
				placeholder: "填写合同履约情况"
			},
			{
				id: "effectiveness",
				label: "监理工作成效",
				type: "textarea",
				required: true,
				maxLength: LONG_TEXT_LIMIT$6,
				placeholder: "填写监理工作成效"
			},
			{
				id: "issuesHandling",
				label: "监理工作中发现的问题及处理情况",
				type: "textarea",
				required: true,
				maxLength: LONG_TEXT_LIMIT$6,
				placeholder: "填写发现的问题及处理情况"
			},
			{
				id: "suggestions",
				label: "说明和建议",
				type: "textarea",
				required: false,
				maxLength: LONG_TEXT_LIMIT$6,
				placeholder: "填写说明和建议"
			}
		]
	}]
};
//#endregion
//#region screens/desktop/catalog-groups/payment-claim.ts
const TEXT_LIMIT$5 = 500;
const LONG_TEXT_LIMIT$5 = 2e3;
const PAYMENT_TYPE_OPTIONS = [
	{
		value: "design",
		label: "设计单位"
	},
	{
		value: "survey",
		label: "勘察单位"
	},
	{
		value: "monitoring",
		label: "监测单位"
	},
	{
		value: "supervision",
		label: "监理单位"
	},
	{
		value: "other",
		label: "其他单位"
	}
];
const paymentFields = [
	{
		id: "requestUnit",
		label: "请款单位",
		type: "text",
		required: true,
		maxLength: TEXT_LIMIT$5,
		placeholder: "如：某施工单位"
	},
	{
		id: "totalInvestment",
		label: "建安总投资（元）",
		type: "decimal",
		required: false,
		currency: true
	},
	{
		id: "contractAmount",
		label: "合同金额（元）",
		type: "decimal",
		required: true,
		currency: true
	},
	{
		id: "periodNo",
		label: "申报期数",
		type: "integer",
		required: true,
		min: 1
	},
	{
		id: "declaredValue",
		label: "申报产值（元）",
		type: "decimal",
		required: true,
		currency: true
	},
	{
		id: "supervisorApprovedValue",
		label: "监理审核产值（元）",
		type: "decimal",
		required: true,
		currency: true
	},
	{
		id: "auditApprovedValue",
		label: "审计审核产值（元）",
		type: "decimal",
		required: false,
		currency: true
	},
	{
		id: "ownerAuditValue",
		label: "业主审计产值（元）",
		type: "decimal",
		required: false,
		currency: true
	},
	{
		id: "paymentRatio",
		label: "合同支付比例（%）",
		type: "percent",
		required: true
	},
	{
		id: "payableAmount",
		label: "本期应支付金额（元）",
		type: "decimal",
		required: false,
		currency: true
	},
	{
		id: "actualPaidAmount",
		label: "实际本期支付金额（元）",
		type: "decimal",
		required: true,
		currency: true
	},
	{
		id: "supervisorOpinion",
		label: "监理单位审核意见",
		type: "textarea",
		required: false,
		maxLength: TEXT_LIMIT$5,
		placeholder: "填写监理单位审核意见"
	}
];
const claimUnitField = {
	id: "claimUnit",
	label: "索赔单位",
	type: "text",
	required: true,
	maxLength: TEXT_LIMIT$5,
	placeholder: "如：某施工单位"
};
const claimDateField = {
	id: "claimDate",
	label: "索赔时间",
	type: "date",
	required: true
};
const claimTailFields = [
	{
		id: "reason",
		label: "索赔事由",
		type: "textarea",
		required: true,
		maxLength: LONG_TEXT_LIMIT$5,
		placeholder: "填写索赔事由"
	},
	{
		id: "supervisorOpinion",
		label: "监理审核意见",
		type: "textarea",
		required: true,
		maxLength: TEXT_LIMIT$5,
		placeholder: "填写监理审核意见"
	},
	{
		id: "ownerOpinion",
		label: "建设单位审批意见",
		type: "textarea",
		required: false,
		maxLength: TEXT_LIMIT$5,
		placeholder: "填写建设单位审批意见"
	},
	{
		id: "auditOpinion",
		label: "审计审核意见",
		type: "textarea",
		required: false,
		maxLength: TEXT_LIMIT$5,
		placeholder: "填写审计审核意见"
	},
	{
		id: "approvalDate",
		label: "审批日期",
		type: "date",
		required: false
	}
];
function approvalDateRule(content) {
	var _content$claimDate, _content$approvalDate;
	const claimDate = String((_content$claimDate = content["claimDate"]) !== null && _content$claimDate !== void 0 ? _content$claimDate : "");
	const approvalDate = String((_content$approvalDate = content["approvalDate"]) !== null && _content$approvalDate !== void 0 ? _content$approvalDate : "");
	if (claimDate.length > 0 && approvalDate.length > 0 && approvalDate < claimDate) return "审批日期不得早于索赔时间";
	return null;
}
const costClaimFields = [
	claimUnitField,
	claimDateField,
	{
		id: "claimAmount",
		label: "索赔金额（元）",
		type: "decimal",
		required: true,
		currency: true
	},
	...claimTailFields,
	{
		id: "approvedAmount",
		label: "审批金额（元）",
		type: "decimal",
		required: false,
		currency: true
	}
];
const scheduleClaimFields = [
	claimUnitField,
	{
		id: "part",
		label: "部位",
		type: "text",
		required: true,
		maxLength: TEXT_LIMIT$5,
		placeholder: "如：3# 楼主体结构"
	},
	claimDateField,
	{
		id: "claimDays",
		label: "索赔工期（天）",
		type: "integer",
		required: true,
		min: 1
	},
	...claimTailFields,
	{
		id: "approvedDays",
		label: "审批工期（天）",
		type: "integer",
		required: false,
		min: 1
	}
];
const paymentClaimGroup = {
	code: "payment_claim",
	label: "工程款支付及索赔",
	enabled: true,
	subTypes: [
		{
			code: "construction_payment",
			label: "施工款项支付情况",
			fields: [
				{
					id: "contractFileId",
					label: "关联合同",
					type: "text",
					required: false,
					maxLength: 36
				},
				...paymentFields,
				{
					id: "notes",
					label: "备注",
					type: "text",
					required: false,
					maxLength: TEXT_LIMIT$5
				}
			]
		},
		{
			code: "other_payment",
			label: "其他款项支付情况",
			fields: [{
				id: "paymentType",
				label: "款项类型",
				type: "select",
				required: true,
				options: PAYMENT_TYPE_OPTIONS
			}, ...paymentFields]
		},
		{
			code: "investment_advice",
			label: "投资建议书",
			tail: {
				noticeForm: false,
				files: false,
				images: false,
				watermark: false
			},
			fields: [
				{
					id: "number",
					label: "编号",
					type: "text",
					required: false,
					maxLength: TEXT_LIMIT$5
				},
				{
					id: "reason",
					label: "事由",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$5,
					placeholder: "填写投资控制事由"
				},
				{
					id: "amount",
					label: "涉及金额（元）",
					type: "decimal",
					required: false,
					currency: true
				},
				{
					id: "advice",
					label: "投资控制建议",
					type: "textarea",
					required: true,
					maxLength: LONG_TEXT_LIMIT$5,
					placeholder: "填写投资控制建议"
				},
				{
					id: "recipient",
					label: "发文对象",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$5,
					placeholder: "填写发文对象"
				},
				{
					id: "content",
					label: "内容",
					type: "textarea",
					required: true,
					maxLength: LONG_TEXT_LIMIT$5,
					placeholder: "填写建议书内容"
				},
				{
					id: "archived",
					label: "是否归档",
					type: "boolean",
					required: true,
					defaultBoolean: false
				},
				{
					id: "majorQualityDefect",
					label: "是否重大质量缺陷",
					type: "boolean",
					required: true,
					defaultBoolean: false
				},
				{
					id: "majorSafetyHazard",
					label: "是否重大安全隐患",
					type: "boolean",
					required: true,
					defaultBoolean: false
				}
			]
		},
		{
			code: "cost_claim",
			label: "费用索赔",
			fields: costClaimFields,
			validate: approvalDateRule
		},
		{
			code: "schedule_claim",
			label: "工期索赔",
			fields: scheduleClaimFields,
			validate: approvalDateRule
		}
	]
};
//#endregion
//#region screens/desktop/catalog-groups/review.ts
const TEXT_LIMIT$4 = 500;
const LONG_TEXT_LIMIT$4 = 2e3;
const REVIEW_ITEM_RESULT_OPTIONS = [{
	value: "conform",
	label: "符合"
}, {
	value: "nonconform",
	label: "不符合"
}];
const REVIEW_TAIL_FIELDS = [
	{
		id: "reviewer",
		label: "审查人（专监）",
		type: "text",
		required: true,
		maxLength: TEXT_LIMIT$4,
		placeholder: "填写姓名"
	},
	{
		id: "approver",
		label: "审核人（总监）",
		type: "text",
		required: true,
		maxLength: TEXT_LIMIT$4,
		placeholder: "填写姓名"
	},
	{
		id: "conclusion",
		label: "审核结论",
		type: "textarea",
		required: true,
		maxLength: TEXT_LIMIT$4,
		placeholder: "填写审核结论"
	}
];
const CONSTRUCTION_PLAN_UPLOADS = [
	{
		code: "organization_design_review",
		label: "施工组织设计审验记录表及报审资料",
		kind: "file",
		max: 3
	},
	{
		code: "non_major_construction_plan_review",
		label: "施工方案(非危大)审验记录表及报审资料",
		kind: "file",
		max: 3
	},
	{
		code: "project_start_review",
		label: "工程开工报审表及报审资料",
		kind: "file",
		max: 3
	},
	{
		code: "project_resume_review",
		label: "工程复工报审表及报审资料",
		kind: "file",
		max: 3
	},
	{
		code: "inspection_plan_review",
		label: "施工检测计划、检测方案审验记录表及报审资料",
		kind: "file",
		max: 3
	},
	{
		code: "schedule_plan_review",
		label: "施工进度计划报审表及报审资料",
		kind: "file",
		max: 3
	}
];
const PERSONNEL_UPLOADS = [
	{
		code: "system_roster",
		label: "上传系统花名册文件",
		kind: "file",
		max: 3
	},
	{
		code: "original_roster",
		label: "上传原始花名册文件",
		kind: "file",
		max: 3
	},
	{
		code: "qualification_verification_of_unit_personnel",
		label: "人员资格报审表及报审资料",
		kind: "file",
		max: 3
	},
	{
		code: "statistics_of_construction_personnel",
		label: "施工人员统计表",
		kind: "file",
		max: 3
	}
];
const REVIEW_FORM_TAIL = {
	noticeForm: true,
	files: false,
	images: true,
	watermark: true
};
const reviewGroup = {
	code: "review",
	label: "审查审核",
	enabled: true,
	specialTabs: [{
		code: "construction_personnel",
		label: "施工人员管理",
		afterSubType: "personnel_qualification"
	}],
	subTypes: [
		{
			code: "company_qualification",
			label: "公司资质审查",
			fields: [
				{
					id: "applicantUnit",
					label: "报审单位（资质单位名称）",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$4,
					placeholder: "填写资质单位名称"
				},
				{
					id: "contractScope",
					label: "承包范围及内容",
					type: "textarea",
					required: true,
					maxLength: TEXT_LIMIT$4,
					placeholder: "填写承包范围及内容"
				},
				{
					id: "items",
					label: "审查内容",
					type: "table",
					required: true,
					addLabel: "添加审查项",
					maxRows: 20,
					columns: [
						{
							id: "itemName",
							label: "审查项",
							type: "text",
							required: true,
							maxLength: TEXT_LIMIT$4
						},
						{
							id: "result",
							label: "结果",
							type: "select",
							required: true,
							options: REVIEW_ITEM_RESULT_OPTIONS
						},
						{
							id: "remark",
							label: "说明",
							type: "text",
							required: false,
							maxLength: TEXT_LIMIT$4
						}
					]
				},
				...REVIEW_TAIL_FIELDS
			]
		},
		{
			code: "personnel_qualification",
			label: "人员资格审查",
			fields: [
				{
					id: "unit",
					label: "所属单位",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$4,
					placeholder: "填写所属单位名称"
				},
				{
					id: "personnel",
					label: "进场人员信息表",
					type: "table",
					required: true,
					addLabel: "添加人员",
					maxRows: 50,
					columns: [
						{
							id: "post",
							label: "岗位名称",
							type: "text",
							required: true,
							maxLength: TEXT_LIMIT$4
						},
						{
							id: "name",
							label: "姓名",
							type: "text",
							required: true,
							maxLength: TEXT_LIMIT$4
						},
						{
							id: "phone",
							label: "电话号码",
							type: "text",
							required: false,
							maxLength: 20
						},
						{
							id: "certificateName",
							label: "证书名称",
							type: "text",
							required: false,
							maxLength: TEXT_LIMIT$4
						},
						{
							id: "certificateNo",
							label: "证书编号",
							type: "text",
							required: false,
							maxLength: 50
						},
						{
							id: "validUntil",
							label: "证书有效期限",
							type: "date",
							required: false
						}
					]
				},
				...REVIEW_TAIL_FIELDS
			],
			uploads: PERSONNEL_UPLOADS,
			tail: REVIEW_FORM_TAIL
		},
		{
			code: "construction_plan",
			label: "非危大施工方案审查",
			fields: [
				{
					id: "planName",
					label: "方案名称",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$4,
					placeholder: "如：模板工程专项施工方案"
				},
				{
					id: "applicantUnit",
					label: "报审单位",
					type: "text",
					required: true,
					maxLength: TEXT_LIMIT$4,
					placeholder: "填写报审单位名称"
				},
				{
					id: "reviewContent",
					label: "审查内容及意见",
					type: "textarea",
					required: true,
					maxLength: LONG_TEXT_LIMIT$4,
					placeholder: "填写审查内容及意见"
				},
				...REVIEW_TAIL_FIELDS
			],
			uploads: CONSTRUCTION_PLAN_UPLOADS,
			tail: REVIEW_FORM_TAIL
		}
	]
};
//#endregion
//#region screens/desktop/catalog-groups/sampling.ts
const TEXT_LIMIT$3 = 500;
const LONG_TEXT_LIMIT$3 = 2e3;
const samplingGroup = {
	code: "sampling",
	label: "见证取样和平行检验",
	enabled: true,
	subTypes: [{
		code: "witness",
		label: "见证取样",
		fields: [
			{
				id: "sampleName",
				label: "样品名称",
				type: "text",
				required: true,
				maxLength: TEXT_LIMIT$3,
				placeholder: "如：钢筋"
			},
			{
				id: "samplingPart",
				label: "取样部位",
				type: "text",
				required: true,
				maxLength: TEXT_LIMIT$3,
				placeholder: "如：3# 楼 5 层"
			},
			{
				id: "sampleModel",
				label: "样品型号",
				type: "text",
				required: false,
				maxLength: TEXT_LIMIT$3,
				placeholder: "如：HRB400E φ20"
			},
			{
				id: "quantity",
				label: "数量",
				type: "decimal",
				required: true
			},
			{
				id: "unit",
				label: "样品单位",
				type: "text",
				required: true,
				maxLength: 20,
				placeholder: "如：组"
			},
			{
				id: "manufacturer",
				label: "生产厂家",
				type: "text",
				required: false,
				maxLength: TEXT_LIMIT$3,
				placeholder: "如：某钢厂"
			},
			{
				id: "witness",
				label: "见证人",
				type: "text",
				required: true,
				maxLength: TEXT_LIMIT$3,
				placeholder: "填写姓名"
			},
			{
				id: "sampledAt",
				label: "取样时间",
				type: "datetime",
				required: true
			},
			{
				id: "sentAt",
				label: "送样时间",
				type: "datetime",
				required: false
			},
			{
				id: "reportDueDate",
				label: "复检/监测报告日期",
				type: "date",
				required: false
			},
			{
				id: "meetsDesign",
				label: "是否满足设计要求",
				type: "boolean",
				required: false
			}
		],
		validate: (content) => {
			var _content$sampledAt, _content$sentAt;
			const sampledAt = String((_content$sampledAt = content["sampledAt"]) !== null && _content$sampledAt !== void 0 ? _content$sampledAt : "");
			const sentAt = String((_content$sentAt = content["sentAt"]) !== null && _content$sentAt !== void 0 ? _content$sentAt : "");
			if (sampledAt.length > 0 && sentAt.length > 0 && sentAt < sampledAt) return "送样时间不得早于取样时间";
			return null;
		}
	}, {
		code: "parallel",
		label: "平行检验",
		fields: [
			{
				id: "testPart",
				label: "检验部位",
				type: "text",
				required: true,
				maxLength: TEXT_LIMIT$3,
				placeholder: "如：3# 楼 5 层"
			},
			{
				id: "testItem",
				label: "检验项目",
				type: "text",
				required: true,
				maxLength: TEXT_LIMIT$3,
				placeholder: "如：钢筋保护层厚度"
			},
			{
				id: "quantity",
				label: "检验数量",
				type: "text",
				required: false,
				maxLength: TEXT_LIMIT$3,
				placeholder: "如：5 处"
			},
			{
				id: "inspector",
				label: "检验人员",
				type: "text",
				required: true,
				maxLength: TEXT_LIMIT$3,
				placeholder: "填写姓名"
			},
			{
				id: "testContent",
				label: "检验内容",
				type: "textarea",
				required: true,
				maxLength: LONG_TEXT_LIMIT$3,
				placeholder: "如：抽测钢筋保护层厚度"
			},
			{
				id: "result",
				label: "检验结果",
				type: "select",
				required: true,
				options: [{
					value: "pass",
					label: "合格"
				}, {
					value: "fail",
					label: "不合格"
				}]
			},
			{
				id: "issues",
				label: "存在问题及处理情况",
				type: "textarea",
				required: false,
				maxLength: LONG_TEXT_LIMIT$3,
				placeholder: "检验结果为不合格时必填"
			},
			{
				id: "rectification",
				label: "整改要求",
				type: "textarea",
				required: false,
				maxLength: TEXT_LIMIT$3,
				placeholder: "如：复查并留存记录"
			}
		],
		validate: (content) => {
			var _content$issues;
			return content["result"] === "fail" && String((_content$issues = content["issues"]) !== null && _content$issues !== void 0 ? _content$issues : "").trim().length === 0 ? "检验结果为不合格时必须填写存在问题及处理情况" : null;
		}
	}]
};
//#endregion
//#region screens/desktop/catalog-groups/side-station.ts
const TEXT_LIMIT$2 = 500;
const LONG_TEXT_LIMIT$2 = 2e3;
const sideStationFields = [
	{
		id: "keyPartProcess",
		label: "旁站关键部位/关键工序",
		type: "text",
		required: true,
		maxLength: TEXT_LIMIT$2,
		placeholder: "如：土方回填、桩基浇筑、结构混凝土、防水、大体积混凝土、顶管盾构"
	},
	{
		id: "contractor",
		label: "施工单位",
		type: "text",
		required: true,
		maxLength: TEXT_LIMIT$2,
		placeholder: "填写施工单位名称"
	},
	{
		id: "sidePart",
		label: "旁站部位",
		type: "text",
		required: true,
		maxLength: TEXT_LIMIT$2,
		placeholder: "如：1# 楼基础"
	},
	{
		id: "startAt",
		label: "旁站开始时间",
		type: "datetime",
		required: true
	},
	{
		id: "endAt",
		label: "旁站结束时间",
		type: "datetime",
		required: true
	},
	{
		id: "managersPresent",
		label: "施工单位管理人员到岗",
		type: "boolean",
		required: true,
		defaultBoolean: true
	},
	{
		id: "workersInput",
		label: "作业人员投入情况",
		type: "text",
		required: false,
		maxLength: TEXT_LIMIT$2,
		placeholder: "如：木工 8 人、钢筋工 6 人"
	},
	{
		id: "materialCheck",
		label: "材料检查验收情况",
		type: "textarea",
		required: false,
		maxLength: TEXT_LIMIT$2,
		placeholder: "填写材料检查验收情况"
	},
	{
		id: "machinery",
		label: "机械设备情况",
		type: "textarea",
		required: false,
		maxLength: TEXT_LIMIT$2,
		placeholder: "填写机械设备情况"
	},
	{
		id: "planConformity",
		label: "与方案、设计符合情况",
		type: "textarea",
		required: false,
		maxLength: TEXT_LIMIT$2,
		placeholder: "填写与方案、设计的符合情况"
	},
	{
		id: "testingSampling",
		label: "试验检测/见证取样情况",
		type: "textarea",
		required: false,
		maxLength: TEXT_LIMIT$2,
		placeholder: "填写试验检测或见证取样情况"
	},
	{
		id: "otherWork",
		label: "其他工作",
		type: "textarea",
		required: false,
		maxLength: TEXT_LIMIT$2,
		placeholder: "填写其他工作"
	},
	{
		id: "constructionStatus",
		label: "关键工序施工情况",
		type: "textarea",
		required: false,
		maxLength: LONG_TEXT_LIMIT$2,
		placeholder: "填写关键工序施工情况"
	},
	{
		id: "issues",
		label: "发现的问题及处理情况",
		type: "textarea",
		required: true,
		maxLength: LONG_TEXT_LIMIT$2,
		placeholder: "填写发现的问题及处理情况"
	},
	{
		id: "rectification",
		label: "整改要求",
		type: "textarea",
		required: false,
		maxLength: TEXT_LIMIT$2,
		placeholder: "填写整改要求"
	}
];
const validate = (content) => {
	var _content$startAt, _content$endAt;
	const startAt = String((_content$startAt = content["startAt"]) !== null && _content$startAt !== void 0 ? _content$startAt : "");
	const endAt = String((_content$endAt = content["endAt"]) !== null && _content$endAt !== void 0 ? _content$endAt : "");
	if (startAt.length > 0 && endAt.length > 0 && endAt < startAt) return "旁站结束时间不得早于开始时间";
	return null;
};
const hazardSideStationFields = [
	{
		id: "hazardId",
		label: "危大工程",
		type: "hazard",
		required: true
	},
	{
		id: "onsiteSupervisionName",
		label: "旁站的关键部位、关键工序",
		type: "text",
		required: false,
		maxLength: TEXT_LIMIT$2,
		placeholder: "填写旁站的关键部位、关键工序"
	},
	{
		id: "siteContractor",
		label: "施工单位",
		type: "text",
		required: false,
		maxLength: TEXT_LIMIT$2,
		placeholder: "填写或选择施工单位"
	},
	{
		id: "part",
		label: "旁站部位",
		type: "text",
		required: true,
		maxLength: TEXT_LIMIT$2,
		placeholder: "如：1# 楼基础"
	},
	{
		id: "startTime",
		label: "旁站开始时间",
		type: "datetime",
		required: false
	},
	{
		id: "endTime",
		label: "旁站结束时间",
		type: "datetime",
		required: false
	},
	{
		id: "managementPersonnelOnDuty",
		label: "管理人员到岗情况",
		type: "text",
		required: false,
		maxLength: TEXT_LIMIT$2,
		placeholder: "填写管理人员到岗情况"
	},
	{
		id: "personnelInputSituation",
		label: "施工作业人员投入情况",
		type: "text",
		required: false,
		maxLength: TEXT_LIMIT$2,
		placeholder: "填写施工作业人员投入情况"
	},
	{
		id: "materialComponentsInspectionAcceptanceStatus",
		label: "安全措施主要材料构配件及检查验收情况",
		type: "textarea",
		required: false,
		maxLength: LONG_TEXT_LIMIT$2,
		placeholder: "填写材料构配件及检查验收情况"
	},
	{
		id: "equipmentQuantity",
		label: "施工机械设备种类及数量",
		type: "text",
		required: false,
		maxLength: TEXT_LIMIT$2,
		placeholder: "填写施工机械设备种类及数量"
	},
	{
		id: "meetConditions",
		label: "施工与方案、设计的符合情况",
		type: "textarea",
		required: false,
		maxLength: LONG_TEXT_LIMIT$2,
		placeholder: "填写施工与方案、设计的符合情况"
	},
	{
		id: "safetyTestingAndInspection",
		label: "安全试验检测",
		type: "textarea",
		required: false,
		maxLength: LONG_TEXT_LIMIT$2,
		placeholder: "填写安全试验检测情况"
	},
	{
		id: "otherWorkSituations",
		label: "安全旁站监理其他工作情况",
		type: "textarea",
		required: false,
		maxLength: LONG_TEXT_LIMIT$2,
		placeholder: "填写安全旁站监理其他工作情况"
	},
	{
		id: "issuesHandlingSituations",
		label: "发现的问题及处理情况",
		type: "textarea",
		required: false,
		maxLength: LONG_TEXT_LIMIT$2,
		placeholder: "填写发现的问题及处理情况"
	},
	{
		id: "rectificationRequirements",
		label: "整改要求",
		type: "textarea",
		required: false,
		maxLength: TEXT_LIMIT$2,
		placeholder: "填写整改要求"
	}
];
const validateHazard = (content) => {
	var _content$startTime, _content$endTime;
	const startTime = String((_content$startTime = content["startTime"]) !== null && _content$startTime !== void 0 ? _content$startTime : "");
	const endTime = String((_content$endTime = content["endTime"]) !== null && _content$endTime !== void 0 ? _content$endTime : "");
	if (startTime.length > 0 && endTime.length > 0 && endTime < startTime) return "旁站结束时间不得早于开始时间";
	return null;
};
const sideStationGroup = {
	code: "side_station",
	label: "旁站",
	enabled: true,
	subTypes: [
		{
			code: "quality",
			label: "质量旁站",
			fields: sideStationFields,
			validate
		},
		{
			code: "safety",
			label: "安全旁站",
			fields: sideStationFields,
			validate
		},
		{
			code: "hazard",
			label: "危大旁站",
			fields: hazardSideStationFields,
			validate: validateHazard
		}
	]
};
//#endregion
//#region screens/desktop/catalog-groups/acceptance.ts
const TEXT_LIMIT$1 = 500;
const LONG_TEXT_LIMIT$1 = 2e3;
const EQUIPMENT_CONCLUSION_OPTIONS = [{
	value: "approved",
	label: "同意进场"
}, {
	value: "rejected",
	label: "不同意进场"
}];
const ACCEPTANCE_RESULT_OPTIONS = [{
	value: "pass",
	label: "通过"
}, {
	value: "fail",
	label: "不通过"
}];
const HAZARD_ACCEPTANCE_RESULT_OPTIONS = [{
	value: "pass",
	label: "验收通过"
}, {
	value: "fail",
	label: "验收不通过"
}];
const equipmentEntryFields = [
	{
		id: "equipmentName",
		label: "设备名称",
		type: "text",
		required: true,
		maxLength: TEXT_LIMIT$1,
		placeholder: "如：塔式起重机"
	},
	{
		id: "specification",
		label: "规格型号",
		type: "text",
		required: false,
		maxLength: TEXT_LIMIT$1,
		placeholder: "如：QTZ63"
	},
	{
		id: "quantity",
		label: "数量",
		type: "decimal",
		required: true
	},
	{
		id: "unit",
		label: "单位",
		type: "text",
		required: true,
		maxLength: 20,
		placeholder: "如：台"
	},
	{
		id: "manufacturer",
		label: "生产厂家",
		type: "text",
		required: false,
		maxLength: TEXT_LIMIT$1,
		placeholder: "填写生产厂家"
	},
	{
		id: "ownerUnit",
		label: "产权单位",
		type: "text",
		required: false,
		maxLength: TEXT_LIMIT$1,
		placeholder: "填写产权单位"
	},
	{
		id: "installUnit",
		label: "安装单位",
		type: "text",
		required: false,
		maxLength: TEXT_LIMIT$1,
		placeholder: "填写安装单位"
	},
	{
		id: "applicantUnit",
		label: "报验单位",
		type: "text",
		required: true,
		maxLength: TEXT_LIMIT$1,
		placeholder: "填写报验单位"
	},
	{
		id: "acceptor",
		label: "监理验收人",
		type: "text",
		required: true,
		maxLength: TEXT_LIMIT$1,
		placeholder: "填写姓名"
	},
	{
		id: "entryDate",
		label: "进场日期",
		type: "date",
		required: true
	},
	{
		id: "acceptanceDate",
		label: "验收日期",
		type: "date",
		required: false
	},
	{
		id: "usagePart",
		label: "使用部位",
		type: "text",
		required: false,
		maxLength: TEXT_LIMIT$1
	},
	{
		id: "annualInspectionUntil",
		label: "年检有效期至",
		type: "date",
		required: false
	},
	{
		id: "nextCheckDate",
		label: "下次检查日期",
		type: "date",
		required: false
	},
	{
		id: "exitDate",
		label: "退场日期",
		type: "date",
		required: false
	},
	{
		id: "conclusion",
		label: "审核结论",
		type: "select",
		required: true,
		options: EQUIPMENT_CONCLUSION_OPTIONS
	},
	{
		id: "rejectReason",
		label: "不同意原因",
		type: "textarea",
		required: false,
		maxLength: TEXT_LIMIT$1,
		placeholder: "审核结论为不同意进场时必填"
	}
];
function acceptanceFields() {
	return [
		{
			id: "workName",
			label: "验收工作名称",
			type: "text",
			required: true,
			maxLength: TEXT_LIMIT$1,
			placeholder: "填写验收工作名称"
		},
		{
			id: "part",
			label: "验收部位",
			type: "text",
			required: true,
			maxLength: TEXT_LIMIT$1,
			placeholder: "如：1# 楼 3 层"
		},
		{
			id: "applicantUnit",
			label: "报验单位",
			type: "text",
			required: true,
			maxLength: TEXT_LIMIT$1,
			placeholder: "填写报验单位"
		},
		{
			id: "acceptors",
			label: "验收人员",
			type: "text",
			required: true,
			maxLength: TEXT_LIMIT$1,
			placeholder: "填写姓名"
		},
		{
			id: "acceptedAt",
			label: "验收时间",
			type: "datetime",
			required: true
		},
		{
			id: "result",
			label: "验收结果",
			type: "select",
			required: true,
			options: ACCEPTANCE_RESULT_OPTIONS
		},
		{
			id: "issues",
			label: "存在问题及处理情况",
			type: "textarea",
			required: false,
			maxLength: LONG_TEXT_LIMIT$1,
			placeholder: "验收结果为不通过时必填"
		},
		{
			id: "rectificationRequirement",
			label: "整改要求",
			type: "textarea",
			required: false,
			maxLength: TEXT_LIMIT$1,
			placeholder: "填写整改要求"
		},
		{
			id: "rectificationStatus",
			label: "整改情况",
			type: "textarea",
			required: false,
			maxLength: TEXT_LIMIT$1,
			placeholder: "填写整改情况"
		},
		{
			id: "reminderTime",
			label: "提醒时间设置",
			type: "datetime",
			required: false
		}
	];
}
const validateAcceptance = (content) => {
	var _content$issues;
	return content["result"] === "fail" && String((_content$issues = content["issues"]) !== null && _content$issues !== void 0 ? _content$issues : "").trim().length === 0 ? "验收结果为不通过时必须填写存在问题及处理情况" : null;
};
const validateEquipmentEntry = (content) => {
	var _content$entryDate, _content$nextCheckDat, _content$exitDate, _content$rejectReason;
	const entryDate = String((_content$entryDate = content["entryDate"]) !== null && _content$entryDate !== void 0 ? _content$entryDate : "");
	const nextCheckDate = String((_content$nextCheckDat = content["nextCheckDate"]) !== null && _content$nextCheckDat !== void 0 ? _content$nextCheckDat : "");
	const exitDate = String((_content$exitDate = content["exitDate"]) !== null && _content$exitDate !== void 0 ? _content$exitDate : "");
	const rejectReason = String((_content$rejectReason = content["rejectReason"]) !== null && _content$rejectReason !== void 0 ? _content$rejectReason : "").trim();
	if (nextCheckDate.length > 0 && entryDate.length > 0 && nextCheckDate < entryDate) return "下次检查日期不得早于进场日期";
	if (exitDate.length > 0 && entryDate.length > 0 && exitDate < entryDate) return "退场日期不得早于进场日期";
	if (content["conclusion"] === "rejected" && rejectReason.length === 0) return "审核结论为不同意进场时必须填写不同意原因";
	if (content["conclusion"] === "approved" && rejectReason.length > 0) return "审核结论为同意进场时不同意原因必须为空";
	return null;
};
const hazardAcceptanceFields = [
	{
		id: "hazardId",
		label: "危大工程",
		type: "hazard",
		required: true
	},
	{
		id: "part",
		label: "验收部位",
		type: "text",
		required: true,
		maxLength: TEXT_LIMIT$1,
		placeholder: "如：1# 楼 3 层"
	},
	{
		id: "inspectionUnit",
		label: "报验单位",
		type: "text",
		required: false,
		maxLength: TEXT_LIMIT$1,
		placeholder: "填写或选择报验单位"
	},
	{
		id: "inspector",
		label: "参加验收人员",
		type: "text",
		required: false,
		maxLength: TEXT_LIMIT$1,
		placeholder: "填写姓名"
	},
	{
		id: "acceptanceTime",
		label: "验收时间",
		type: "datetime",
		required: false
	},
	{
		id: "acceptanceResult",
		label: "验收结果",
		type: "select",
		required: false,
		options: HAZARD_ACCEPTANCE_RESULT_OPTIONS
	},
	{
		id: "existingProblem",
		label: "存在问题及处理情况",
		type: "textarea",
		required: false,
		maxLength: LONG_TEXT_LIMIT$1,
		placeholder: "填写存在问题及处理情况"
	},
	{
		id: "rectificationRequirements",
		label: "整改要求",
		type: "textarea",
		required: false,
		maxLength: TEXT_LIMIT$1,
		placeholder: "填写整改要求"
	}
];
const DIVISION_UPLOADS = [
	{
		code: "engineering_quality_assessment_report",
		label: "质量评估报告、验收方案",
		kind: "file",
		max: 3
	},
	{
		code: "inspection_report",
		label: "验收报验资料",
		kind: "file",
		max: 3
	},
	{
		code: "acceptance_record_form_of_the_supervisory_department",
		label: "主管部门验收记录单",
		kind: "file",
		max: 3
	},
	{
		code: "meeting_minutes",
		label: "会议纪要",
		kind: "file",
		max: 3
	},
	{
		code: "rectification_reply",
		label: "整改回复",
		kind: "file",
		max: 3
	}
];
const UNIT_UPLOADS = [
	{
		code: "engineering_quality_assessment_report",
		label: "工程质量评估报告",
		kind: "file",
		max: 3
	},
	{
		code: "acceptance_plan",
		label: "验收方案",
		kind: "file",
		max: 3
	},
	{
		code: "acceptance_reporting_material",
		label: "验收报验资料",
		kind: "file",
		max: 3
	},
	{
		code: "supervisory_department_acceptance_record",
		label: "主管部门验收记录单",
		kind: "file",
		max: 3
	},
	{
		code: "meeting_minutes",
		label: "会议纪要",
		kind: "file",
		max: 3
	},
	{
		code: "rectification_reply",
		label: "整改回复",
		kind: "file",
		max: 3
	},
	{
		code: "archiv",
		label: "备案表",
		kind: "file",
		max: 3
	}
];
const ACCEPTANCE_DIVISION_TAIL = {
	noticeForm: true,
	files: false,
	images: true,
	watermark: true
};
const acceptanceGroup = {
	code: "acceptance",
	label: "验收情况",
	enabled: true,
	subTypes: [
		{
			code: "equipment_entry",
			label: "施工机械设备进场验收",
			fields: equipmentEntryFields,
			validate: validateEquipmentEntry
		},
		{
			code: "safety",
			label: "安全验收",
			fields: acceptanceFields(),
			validate: validateAcceptance
		},
		{
			code: "inspection_lot",
			label: "检验批·分项工程验收",
			fields: acceptanceFields(),
			validate: validateAcceptance
		},
		{
			code: "division",
			label: "分部工程验收",
			fields: acceptanceFields(),
			validate: validateAcceptance,
			uploads: DIVISION_UPLOADS,
			tail: ACCEPTANCE_DIVISION_TAIL
		},
		{
			code: "unit",
			label: "单位工程验收",
			fields: acceptanceFields(),
			validate: validateAcceptance,
			uploads: UNIT_UPLOADS,
			tail: ACCEPTANCE_DIVISION_TAIL
		},
		{
			code: "hazard",
			label: "危大工程验收",
			fields: hazardAcceptanceFields
		}
	]
};
//#endregion
//#region screens/desktop/catalog-groups/meeting.ts
const TEXT_LIMIT = 500;
const LONG_TEXT_LIMIT = 2e3;
const MEETING_CATEGORY_OPTIONS = [{
	value: "quality",
	label: "质量类"
}, {
	value: "safety",
	label: "安全类"
}];
function meetingBaseFields() {
	return [
		{
			id: "meetingAt",
			label: "会议时间",
			type: "datetime",
			required: true
		},
		{
			id: "location",
			label: "会议地点",
			type: "text",
			required: true,
			maxLength: TEXT_LIMIT,
			placeholder: "填写会议地点"
		},
		{
			id: "host",
			label: "会议主持人",
			type: "text",
			required: true,
			maxLength: TEXT_LIMIT,
			placeholder: "填写姓名"
		},
		{
			id: "recorder",
			label: "会议记录人",
			type: "text",
			required: true,
			maxLength: TEXT_LIMIT,
			placeholder: "填写姓名"
		}
	];
}
const meetingContent = {
	id: "content",
	label: "会议内容",
	type: "textarea",
	required: false,
	maxLength: LONG_TEXT_LIMIT
};
const reminderFields = [{
	id: "reminderContent",
	label: "需提醒事件内容",
	type: "textarea",
	required: false,
	maxLength: LONG_TEXT_LIMIT
}, {
	id: "reminderTime",
	label: "提醒时间设置",
	type: "datetime",
	required: false
}];
//#endregion
//#region screens/desktop/catalog.ts
const DAILY_RECORD_GROUPS = [
	constructionGroup,
	inspectionGroup,
	sideStationGroup,
	materialInspectionGroup,
	samplingGroup,
	reviewGroup,
	acceptanceGroup,
	checkGroup,
	{
		code: "meeting",
		label: "会议情况",
		enabled: true,
		subTypes: [
			{
				code: "first_site",
				label: "第一次工地会议",
				fields: [
					{
						id: "topic",
						label: "会议主题",
						type: "text",
						required: true,
						maxLength: TEXT_LIMIT,
						placeholder: "填写会议主题"
					},
					...meetingBaseFields(),
					meetingContent
				]
			},
			{
				code: "regular",
				label: "监理例会",
				fields: [
					{
						id: "meetingName",
						label: "会议名称",
						type: "text",
						required: true,
						maxLength: TEXT_LIMIT,
						placeholder: "如：监理例会"
					},
					{
						id: "session",
						label: "会议期数",
						type: "integer",
						required: true,
						min: 1
					},
					...meetingBaseFields(),
					...reminderFields,
					meetingContent
				]
			},
			{
				code: "topic",
				label: "专题会议",
				fields: [
					{
						id: "topic",
						label: "会议主题",
						type: "text",
						required: true,
						maxLength: TEXT_LIMIT,
						placeholder: "填写会议主题"
					},
					{
						id: "category",
						label: "类别",
						type: "select",
						required: true,
						options: MEETING_CATEGORY_OPTIONS
					},
					...meetingBaseFields(),
					...reminderFields,
					meetingContent
				]
			}
		]
	},
	paymentClaimGroup,
	documentGroup,
	otherGroup
];
function findRecordGroup(groupCode) {
	return DAILY_RECORD_GROUPS.find((group) => group.code === groupCode);
}
function findRecordSubType(groupCode, subType) {
	var _findRecordGroup;
	return (_findRecordGroup = findRecordGroup(groupCode)) === null || _findRecordGroup === void 0 ? void 0 : _findRecordGroup.subTypes.find((item) => item.code === subType);
}
const FULL_RECORD_TAIL_CAPABILITY = {
	noticeForm: true,
	files: true,
	images: true,
	watermark: true
};
function recordTailCapability(subType) {
	var _subType$tail;
	return (_subType$tail = subType === null || subType === void 0 ? void 0 : subType.tail) !== null && _subType$tail !== void 0 ? _subType$tail : FULL_RECORD_TAIL_CAPABILITY;
}
function recordUploadFields(subType) {
	var _subType$uploads;
	return (_subType$uploads = subType === null || subType === void 0 ? void 0 : subType.uploads) !== null && _subType$uploads !== void 0 ? _subType$uploads : [];
}
function recordGroupLabel(groupCode) {
	var _findRecordGroup$labe, _findRecordGroup2;
	return (_findRecordGroup$labe = (_findRecordGroup2 = findRecordGroup(groupCode)) === null || _findRecordGroup2 === void 0 ? void 0 : _findRecordGroup2.label) !== null && _findRecordGroup$labe !== void 0 ? _findRecordGroup$labe : "";
}
/** 把独立页签按 `afterSubType` 插入记录子类型页签之间；未指定位置的排在最后。 */
function buildTabEntries(group) {
	var _group$specialTabs;
	const special = (_group$specialTabs = group.specialTabs) !== null && _group$specialTabs !== void 0 ? _group$specialTabs : [];
	const placed = /* @__PURE__ */ new Set();
	const entries = [];
	const pushSpecial = (tab) => {
		if (tab === void 0 || placed.has(tab.code)) return;
		placed.add(tab.code);
		entries.push({
			kind: "special",
			code: tab.code,
			label: tab.label
		});
	};
	for (const subType of group.subTypes) {
		entries.push({
			kind: "record",
			code: subType.code,
			label: subType.label
		});
		for (const tab of special) if (tab.afterSubType === subType.code) pushSpecial(tab);
	}
	for (const tab of special) pushSpecial(tab);
	return entries;
}
//#endregion
//#region screens/desktop/calendar-date.ts
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u;
function isValidRecordDate(value) {
	if (!DATE_PATTERN.test(value)) return false;
	const parsed = /* @__PURE__ */ new Date(`${value}T00:00:00Z`);
	return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function isValidRecordDateTime(value) {
	if (!DATETIME_PATTERN.test(value)) return false;
	const [datePart, timePart] = value.split("T");
	if (datePart === void 0 || timePart === void 0) return false;
	if (!isValidRecordDate(datePart)) return false;
	const [hour, minute] = timePart.split(":").map(Number);
	return hour !== void 0 && minute !== void 0 && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;
}
//#endregion
//#region screens/desktop/fields/checklist-field.ts
function emptyChecklistValue(items) {
	return JSON.stringify(items.map(() => null));
}
function parseChecklistValue(value, items) {
	let parsed;
	try {
		parsed = JSON.parse(value);
	} catch {
		return items.map(() => null);
	}
	if (!Array.isArray(parsed)) return items.map(() => null);
	return items.map((item, index) => {
		const selected = parsed[index];
		return typeof selected === "string" && item.options.includes(selected) ? selected : null;
	});
}
//#endregion
//#region screens/desktop/record-content.ts
function createEmptyValues(subType, recordDate) {
	const values = { recordDate };
	for (const field of subType.fields) {
		var _field$defaultBoolean;
		if (field.type === "table") continue;
		if (field.type === "checklist") {
			values[field.id] = emptyChecklistValue(field.items);
			continue;
		}
		values[field.id] = field.type === "boolean" && field.required ? String((_field$defaultBoolean = field.defaultBoolean) !== null && _field$defaultBoolean !== void 0 ? _field$defaultBoolean : true) : "";
	}
	return values;
}
function createEmptyTableRows(subType) {
	const rows = {};
	for (const field of subType.fields) if (field.type === "table") rows[field.id] = [];
	return rows;
}
function cellString(value) {
	if (typeof value === "boolean") return value ? "true" : "false";
	if (typeof value === "number") return String(value);
	return typeof value === "string" ? value : "";
}
function booleanFromValue(value) {
	if (value === "true") return true;
	if (value === "false") return false;
}
function collectCell(column, raw) {
	var _booleanFromValue;
	const value = (raw !== null && raw !== void 0 ? raw : "").trim();
	if (column.type === "boolean") return (_booleanFromValue = booleanFromValue(value)) !== null && _booleanFromValue !== void 0 ? _booleanFromValue : false;
	if (column.type === "integer") return value.length === 0 ? 0 : Number(value);
	return value;
}
function collectRecordContent(subType, values, arrays) {
	const content = {};
	for (const field of subType.fields) {
		var _values$field$id2;
		if (field.type === "table") {
			var _arrays$field$id;
			content[field.id] = ((_arrays$field$id = arrays[field.id]) !== null && _arrays$field$id !== void 0 ? _arrays$field$id : []).map((row) => Object.fromEntries(field.columns.map((column) => [column.id, collectCell(column, row[column.id])])));
			continue;
		}
		if (field.type === "boolean") {
			const parsed = booleanFromValue(values[field.id]);
			if (parsed !== void 0) content[field.id] = parsed;
			continue;
		}
		if (field.type === "checklist") {
			var _values$field$id;
			content[field.id] = parseChecklistValue((_values$field$id = values[field.id]) !== null && _values$field$id !== void 0 ? _values$field$id : "", field.items);
			continue;
		}
		const value = ((_values$field$id2 = values[field.id]) !== null && _values$field$id2 !== void 0 ? _values$field$id2 : "").trim();
		if (value.length === 0 && !field.required) continue;
		content[field.id] = field.type === "integer" && value.length > 0 ? Number(value) : value;
	}
	return content;
}
function charLength(value) {
	return [...value].length;
}
const DECIMAL_PATTERN = /^\d{1,12}(\.\d{1,2})?$/u;
function validateScalar(rule, raw) {
	const value = raw.trim();
	if (rule.required && value.length === 0) return `${rule.label}不能为空`;
	if (value.length === 0) return null;
	if (rule.maxLength !== void 0 && charLength(value) > rule.maxLength) return `${rule.label}不能超过 ${rule.maxLength} 字`;
	switch (rule.type) {
		case "boolean": return value === "true" || value === "false" ? null : `请选择${rule.label}`;
		case "select":
			var _rule$options;
			return ((_rule$options = rule.options) === null || _rule$options === void 0 ? void 0 : _rule$options.some((option) => option.value === value)) === true ? null : `请选择${rule.label}`;
		case "date": return isValidRecordDate(value) ? null : `${rule.label}不合法`;
		case "datetime": return isValidRecordDateTime(value) ? null : `${rule.label}不合法`;
		case "integer": {
			var _rule$min, _rule$max;
			const number = Number(value);
			const min = (_rule$min = rule.min) !== null && _rule$min !== void 0 ? _rule$min : 0;
			const max = (_rule$max = rule.max) !== null && _rule$max !== void 0 ? _rule$max : 999999;
			return Number.isInteger(number) && number >= min && number <= max ? null : `${rule.label}须为 ${min}～${max} 的整数`;
		}
		case "decimal": return DECIMAL_PATTERN.test(value) ? null : `${rule.label}须为非负数，最多 2 位小数`;
		case "percent": {
			const number = Number(value);
			return DECIMAL_PATTERN.test(value) && number <= 100 ? null : `${rule.label}须在 0～100 之间`;
		}
		default: return null;
	}
}
function validateTable(field, content) {
	var _field$maxRows;
	const raw = content[field.id];
	if (raw === void 0) return field.required ? `${field.label}不能为空` : null;
	if (!Array.isArray(raw)) return `${field.label}格式不正确`;
	const maxRows = (_field$maxRows = field.maxRows) !== null && _field$maxRows !== void 0 ? _field$maxRows : 20;
	if (raw.length > maxRows) return `${field.label}最多 ${maxRows} 行`;
	if (field.required && raw.length === 0) return `${field.label}不能为空`;
	for (const [index, item] of raw.entries()) {
		const row = typeof item === "object" && item !== null ? item : {};
		for (const column of field.columns) {
			var _column$min, _column$max;
			const value = cellString(row[column.id]);
			const error = validateScalar({
				type: column.type,
				label: `${field.label}第 ${index + 1} 行${column.label}`,
				required: column.required === true,
				maxLength: column.maxLength,
				options: column.options,
				min: (_column$min = column.min) !== null && _column$min !== void 0 ? _column$min : 0,
				max: (_column$max = column.max) !== null && _column$max !== void 0 ? _column$max : 999999
			}, value);
			if (error !== null) return error;
		}
	}
	return null;
}
function validateChecklist(field, content) {
	const raw = content[field.id];
	if (raw === void 0) return field.required ? `${field.label}不能为空` : null;
	if (!Array.isArray(raw) || raw.length !== field.items.length) return `${field.label}须包含 ${field.items.length} 项`;
	for (const [index, item] of field.items.entries()) {
		const selected = raw[index];
		if (selected === null) continue;
		if (typeof selected !== "string" || !item.options.includes(selected)) return `${field.label}第 ${index + 1} 项选项不合法`;
	}
	return null;
}
function validateRecordContent(subType, content) {
	var _subType$validate, _subType$validate2;
	for (const field of subType.fields) {
		var _field$min, _field$max;
		if (field.type === "table") {
			const error = validateTable(field, content);
			if (error !== null) return error;
			continue;
		}
		if (field.type === "checklist") {
			const error = validateChecklist(field, content);
			if (error !== null) return error;
			continue;
		}
		const error = validateScalar({
			type: field.type,
			label: field.label,
			required: field.required,
			maxLength: "maxLength" in field ? field.maxLength : void 0,
			options: "options" in field ? field.options : void 0,
			min: field.type === "integer" ? (_field$min = field.min) !== null && _field$min !== void 0 ? _field$min : 0 : void 0,
			max: field.type === "integer" ? (_field$max = field.max) !== null && _field$max !== void 0 ? _field$max : 999999 : void 0
		}, cellString(content[field.id]));
		if (error !== null) return error;
	}
	return (_subType$validate = (_subType$validate2 = subType.validate) === null || _subType$validate2 === void 0 ? void 0 : _subType$validate2.call(subType, content)) !== null && _subType$validate !== void 0 ? _subType$validate : null;
}
//#endregion

module.exports = {
  DAILY_RECORD_GROUPS, buildTabEntries, findRecordGroup, findRecordSubType, recordGroupLabel,
  recordTailCapability, recordUploadFields, createEmptyValues, createEmptyTableRows, cellString,
  formatNumber, formatDate, formatMoney, formatPercent, parseChecklistValue, emptyChecklistValue,
  collectRecordContent, validateRecordContent,
}
