/**
 * 立达危大工程类型字典（只读常量，F-50）。
 *
 * 来源：立达接口 `get_major_highrisk_project_type`（2026-11-30 只读核对），
 * 8 个类别、47 条具体条目，条目文字逐字照搬；`value` 为类别序号 0～7，
 * 条目的 `value` 即条目文字，`is_super_danger` 为是否超危大。
 */

export interface LidaHazardTypeItem {
  readonly name: string;
  readonly value: string;
  readonly is_super_danger: boolean;
}

export interface LidaHazardType {
  readonly name: string;
  readonly value: number;
  readonly children: readonly LidaHazardTypeItem[];
}

/** 立达类型字典原样结构（顺序即立达显示顺序）。 */
export const HAZARD_TYPES: readonly LidaHazardType[] = [
  {
    "name": "基坑工程",
    "value": 0,
    "children": [
      {
        "name": "开挖深度超过 3m(含 3m)的基坑(槽)的土方开挖、支护、降水工程。",
        "value": "开挖深度超过 3m(含 3m)的基坑(槽)的土方开挖、支护、降水工程。",
        "is_super_danger": false
      },
      {
        "name": "开挖深度虽未超过 3m，但地质条件、周围环境和地下管线复杂，或影响毗邻建、构筑物安全的基坑(槽)的土方开挖、支护、降水工程。",
        "value": "开挖深度虽未超过 3m，但地质条件、周围环境和地下管线复杂，或影响毗邻建、构筑物安全的基坑(槽)的土方开挖、支护、降水工程。",
        "is_super_danger": false
      },
      {
        "name": "开挖深度超过 5m(含 5m)的基坑(槽)的土方开挖、支护、降水工程，或超过 3m(含3m)但现场地质情况和周围环境较复杂的土质基坑、极破碎的软岩基坑以及极软岩基坑。",
        "value": "开挖深度超过 5m(含 5m)的基坑(槽)的土方开挖、支护、降水工程，或超过 3m(含3m)但现场地质情况和周围环境较复杂的土质基坑、极破碎的软岩基坑以及极软岩基坑。",
        "is_super_danger": true
      }
    ]
  },
  {
    "name": "模板工程",
    "value": 1,
    "children": [
      {
        "name": "各类工具式模板工程:包括滑模、爬模、飞模、挂篮、隧道模等工程",
        "value": "各类工具式模板工程:包括滑模、爬模、飞模、挂篮、隧道模等工程",
        "is_super_danger": false
      },
      {
        "name": "混凝土模板支撑工程:搭设高度5m及以上;搭设跨度10m及以上;施工总荷载10kN/酷及以上:集中线荷载15kN/m及以上;高度大于支撑水平投影宽度且相对独立无联系构件的混凝土模板支撑工程。",
        "value": "混凝土模板支撑工程:搭设高度5m及以上;搭设跨度10m及以上;施工总荷载10kN/酷及以上:集中线荷载15kN/m及以上;高度大于支撑水平投影宽度且相对独立无联系构件的混凝土模板支撑工程。",
        "is_super_danger": false
      },
      {
        "name": "承重支撑体系:用于钢结构安装等满堂支撑体系。",
        "value": "承重支撑体系:用于钢结构安装等满堂支撑体系。",
        "is_super_danger": false
      },
      {
        "name": "各类工具式模板工程:包括滑模、爬模、飞模、挂篮、隧道模等工程。",
        "value": "各类工具式模板工程:包括滑模、爬模、飞模、挂篮、隧道模等工程。",
        "is_super_danger": true
      },
      {
        "name": "混凝土模板支撑工程:搭设高度8m及以上;搭设跨度18m及以上，施工总荷载15kN/㎡及以上;集中线荷载20kN/m及以上。",
        "value": "混凝土模板支撑工程:搭设高度8m及以上;搭设跨度18m及以上，施工总荷载15kN/㎡及以上;集中线荷载20kN/m及以上。",
        "is_super_danger": true
      },
      {
        "name": "承重支撑体系:用于钢结构安装等满堂支撑体系，承受单点集中荷载7kN以上。",
        "value": "承重支撑体系:用于钢结构安装等满堂支撑体系，承受单点集中荷载7kN以上。",
        "is_super_danger": true
      }
    ]
  },
  {
    "name": "起重吊装及安装拆卸工程",
    "value": 2,
    "children": [
      {
        "name": "采用非常规起重设备、方法，且单件起吊重量在10kN及以上的起重吊装工程。",
        "value": "采用非常规起重设备、方法，且单件起吊重量在10kN及以上的起重吊装工程。",
        "is_super_danger": false
      },
      {
        "name": "采用起重机械进行安装的工程。",
        "value": "采用起重机械进行安装的工程。",
        "is_super_danger": false
      },
      {
        "name": "起重机械设备自身的安装、拆卸。",
        "value": "起重机械设备自身的安装、拆卸。",
        "is_super_danger": false
      },
      {
        "name": "采用非常规起重设备、方法，且单件起吊重量在100kN及以上的起重吊装工程。",
        "value": "采用非常规起重设备、方法，且单件起吊重量在100kN及以上的起重吊装工程。",
        "is_super_danger": true
      },
      {
        "name": "起重量300kN及以上,或搭设总高度 200m及以上,或搭设基础标高在200m及以上的起重机械安装和拆卸工程。",
        "value": "起重量300kN及以上,或搭设总高度 200m及以上,或搭设基础标高在200m及以上的起重机械安装和拆卸工程。",
        "is_super_danger": true
      }
    ]
  },
  {
    "name": "脚手架工程",
    "value": 3,
    "children": [
      {
        "name": "搭设高度 24m 及以上的落地式钢管脚手架工程。",
        "value": "搭设高度 24m 及以上的落地式钢管脚手架工程。",
        "is_super_danger": false
      },
      {
        "name": "附着式升降脚手架工程。",
        "value": "附着式升降脚手架工程。",
        "is_super_danger": false
      },
      {
        "name": "悬挑式脚手架工程。",
        "value": "悬挑式脚手架工程。",
        "is_super_danger": false
      },
      {
        "name": "高处作业吊篮。",
        "value": "高处作业吊篮。",
        "is_super_danger": false
      },
      {
        "name": "卸料平台操作平台工程。",
        "value": "卸料平台操作平台工程。",
        "is_super_danger": false
      },
      {
        "name": "异型脚手架工程。",
        "value": "异型脚手架工程。",
        "is_super_danger": false
      },
      {
        "name": "搭设高度 50m 及以上落地式钢管脚手架工程。",
        "value": "搭设高度 50m 及以上落地式钢管脚手架工程。",
        "is_super_danger": true
      },
      {
        "name": "提升高度在 150m及以上的附着式升降脚手架工程或附着式升降操作平台工程。",
        "value": "提升高度在 150m及以上的附着式升降脚手架工程或附着式升降操作平台工程。",
        "is_super_danger": true
      },
      {
        "name": "分段架体搭设高度 20m 及以上的悬挑式脚手架工程。",
        "value": "分段架体搭设高度 20m 及以上的悬挑式脚手架工程。",
        "is_super_danger": true
      }
    ]
  },
  {
    "name": "建筑边坡工程",
    "value": 4,
    "children": [
      {
        "name": "岩质挖方边坡高度大于15m，或安全等级为一级的边坡。",
        "value": "岩质挖方边坡高度大于15m，或安全等级为一级的边坡。",
        "is_super_danger": false
      },
      {
        "name": "土质挖方边坡、路堤边坡高度大于10m或不良地质地段、特殊岩土地段的路堤、挖方边坡。",
        "value": "土质挖方边坡、路堤边坡高度大于10m或不良地质地段、特殊岩土地段的路堤、挖方边坡。",
        "is_super_danger": false
      },
      {
        "name": "岩质挖方边坡高度大于 30m。",
        "value": "岩质挖方边坡高度大于 30m。",
        "is_super_danger": true
      },
      {
        "name": "土质挖方边坡、路堤边坡高度大于15m.",
        "value": "土质挖方边坡、路堤边坡高度大于15m.",
        "is_super_danger": true
      }
    ]
  },
  {
    "name": "拆除工程",
    "value": 5,
    "children": [
      {
        "name": "可能影响行人、交通、电力设施、通讯设施或其它建、构筑物安全的拆除工程。",
        "value": "可能影响行人、交通、电力设施、通讯设施或其它建、构筑物安全的拆除工程。",
        "is_super_danger": false
      },
      {
        "name": "码头、桥梁、高架、烟囱、水塔或拆除中容易引起有毒有害气(液)体或粉尘扩散、易燃易爆事故发生的特殊建、构筑物的拆除工程。",
        "value": "码头、桥梁、高架、烟囱、水塔或拆除中容易引起有毒有害气(液)体或粉尘扩散、易燃易爆事故发生的特殊建、构筑物的拆除工程。",
        "is_super_danger": true
      },
      {
        "name": "文物保护建筑、优秀历史建筑或历史文化风貌区影响范围内的拆除工程。",
        "value": "文物保护建筑、优秀历史建筑或历史文化风貌区影响范围内的拆除工程。",
        "is_super_danger": true
      }
    ]
  },
  {
    "name": "暗挖工程",
    "value": 6,
    "children": [
      {
        "name": "采用矿山法、盾构法、顶管法施工的隧道、洞室工程。",
        "value": "采用矿山法、盾构法、顶管法施工的隧道、洞室工程。",
        "is_super_danger": false
      },
      {
        "name": "采用矿山法、盾构法、顶管法施工的隧道、洞室工程。",
        "value": "采用矿山法、盾构法、顶管法施工的隧道、洞室工程。",
        "is_super_danger": true
      }
    ]
  },
  {
    "name": "其他",
    "value": 7,
    "children": [
      {
        "name": "建筑幕墙安装工程。",
        "value": "建筑幕墙安装工程。",
        "is_super_danger": false
      },
      {
        "name": "钢结构、网架和索膜结构安装工程。",
        "value": "钢结构、网架和索膜结构安装工程。",
        "is_super_danger": false
      },
      {
        "name": "人工挖孔桩工程。",
        "value": "人工挖孔桩工程。",
        "is_super_danger": false
      },
      {
        "name": "水下作业工程。",
        "value": "水下作业工程。",
        "is_super_danger": false
      },
      {
        "name": "装配式建筑混凝土预制构件安装工程。",
        "value": "装配式建筑混凝土预制构件安装工程。",
        "is_super_danger": false
      },
      {
        "name": "大体积混凝土工程中，高度大于2米及以上的双层或多层钢筋绑扎工程。",
        "value": "大体积混凝土工程中，高度大于2米及以上的双层或多层钢筋绑扎工程。",
        "is_super_danger": false
      },
      {
        "name": "地下室无梁楼盖施工及覆土工程。",
        "value": "地下室无梁楼盖施工及覆土工程。",
        "is_super_danger": false
      },
      {
        "name": "施工周围环境复杂和占道族工工程。",
        "value": "施工周围环境复杂和占道族工工程。",
        "is_super_danger": false
      },
      {
        "name": "采用新技术、新工艺、新材料、新设备及尚无相关技术标准的危险性较大的分部分项工程。",
        "value": "采用新技术、新工艺、新材料、新设备及尚无相关技术标准的危险性较大的分部分项工程。",
        "is_super_danger": false
      },
      {
        "name": "施工高度 50m 及以上的建筑暮墙安装工程。",
        "value": "施工高度 50m 及以上的建筑暮墙安装工程。",
        "is_super_danger": true
      },
      {
        "name": "跨度大于 36m及以上的钢结构安装工程:跨度大于60m及以上的网架和索膜结构安装工程。",
        "value": "跨度大于 36m及以上的钢结构安装工程:跨度大于60m及以上的网架和索膜结构安装工程。",
        "is_super_danger": true
      },
      {
        "name": "开挖深度超过 16m 的人工挖孔桩工程。",
        "value": "开挖深度超过 16m 的人工挖孔桩工程。",
        "is_super_danger": true
      },
      {
        "name": "水下作业工程。",
        "value": "水下作业工程。",
        "is_super_danger": true
      },
      {
        "name": "重量1000kN及以上的大型结构整体提升、平移、转体等施工工艺。",
        "value": "重量1000kN及以上的大型结构整体提升、平移、转体等施工工艺。",
        "is_super_danger": true
      },
      {
        "name": "采用新技术、新工艺、新材料、新设备及尚无相关技术标准的危险性较大的分部分项工程。",
        "value": "采用新技术、新工艺、新材料、新设备及尚无相关技术标准的危险性较大的分部分项工程。",
        "is_super_danger": true
      }
    ]
  }
];

const TYPE_BY_VALUE = new Map<number, LidaHazardType>(
  HAZARD_TYPES.map((type) => [type.value, type] as const),
);

/** 类别 value → 立达类别；不存在返回 undefined。 */
export function findHazardType(value: number): LidaHazardType | undefined {
  return TYPE_BY_VALUE.get(value);
}

/**
 * 条目文字是否属于所选类别。
 * 立达字典中有同文条目分属「危大/超危大」两种情况，因此只能按文字校验，具体 `is_super_danger` 由用户选择。
 */
export function isHazardContentInCategory(value: number, content: string): boolean {
  const type = TYPE_BY_VALUE.get(value);
  return type !== undefined && type.children.some((item) => item.value === content);
}
