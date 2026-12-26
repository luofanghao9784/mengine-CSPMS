import { Grid } from "@lanyun/ui"
import { useCallback, useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  listCompanyPartyRegions,
  type PartyRegionChildrenResponse,
  type PartyRegionOption,
} from "@/lib/api/parties"
import type { ApiResult } from "@/lib/api/client"

/** 地区选项加载函数：默认公司侧接口，平台页注入 `/platform/party-regions`。 */
export type LoadPartyRegions = (
  parent?: string,
  signal?: AbortSignal,
) => Promise<ApiResult<PartyRegionChildrenResponse>>

interface RegionOptionsState {
  readonly status: "idle" | "loading" | "ready" | "error"
  readonly items: readonly PartyRegionOption[]
}

function useRegionOptions(
  parent: string | undefined,
  enabled: boolean,
  loadRegions: LoadPartyRegions,
) {
  const [state, setState] = useState<RegionOptionsState>({ status: "idle", items: [] })
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    if (!enabled) {
      setState({ status: "idle", items: [] })
      return
    }
    const controller = new AbortController()
    setState({ status: "loading", items: [] })
    void loadRegions(parent, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      if (!result.ok) {
        setState({ status: "error", items: [] })
        return
      }
      setState({ status: "ready", items: [...result.data.items] })
    })
    return () => {
      controller.abort()
    }
  }, [enabled, loadRegions, parent, reloadKey])

  const reload = useCallback(() => {
    setReloadKey((current) => current + 1)
  }, [])

  return { ...state, reload }
}

function selectedName(options: readonly PartyRegionOption[], code: string | undefined): string | null {
  if (code === undefined) return null
  return options.find((option) => option.code === code)?.name ?? null
}

function placeholderFor(
  level: 0 | 1 | 2,
  state: RegionOptionsState,
  parentSelected: boolean,
): string {
  if (level !== 0 && !parentSelected) {
    return level === 1 ? "请先选择省份" : "请先选择城市"
  }
  if (state.status === "loading") return "加载中…"
  return level === 0 ? "请选择省份" : level === 1 ? "请选择城市" : "请选择区县"
}

export interface AuthorityRegionFieldProps {
  /** 表单 label 的 htmlFor 目标（挂在省级选择触发器上）。 */
  readonly id?: string
  /** 已选结构化路径代码（省/市/区，1–3 段）。 */
  readonly value: readonly string[]
  /** 旧 `region` 自由文本：只读展示，不参与编辑。 */
  readonly legacyText?: string | null
  readonly onChange: (codes: string[]) => void
  /** 平台页要求选到的固定层级；省略时可选择到任一级。 */
  readonly fixedLevel?: 1 | 2 | 3
  /** 地区选项加载函数；默认公司侧 `listCompanyPartyRegions`。 */
  readonly loadRegions?: LoadPartyRegions
}

/**
 * F-97-10 主管部门地区省/市/区级联选择。
 *
 * 选项通过 `GET /company/party-regions?parent=` 逐级加载；平台页可注入
 * `GET /platform/party-regions` 并按固定级别只展示所需层数。换上级清空下级，
 * 旧自由文本原样只读展示，选新路径不会覆盖它。
 */
export function AuthorityRegionField({
  id,
  value,
  legacyText,
  onChange,
  fixedLevel,
  loadRegions = listCompanyPartyRegions,
}: AuthorityRegionFieldProps) {
  const levels = fixedLevel ?? 3
  const levelName = levels === 1 ? "省级" : levels === 2 ? "市级" : "区级"
  const province = useRegionOptions(undefined, true, loadRegions)
  const city = useRegionOptions(value[0], levels >= 2 && value[0] !== undefined, loadRegions)
  const district = useRegionOptions(value[1], levels >= 3 && value[1] !== undefined, loadRegions)

  const levelOptions = [province, city, district] as const
  const selectedNames = value.map((code, index) => {
    if (index >= levels) return code
    const options = levelOptions[index]?.items ?? []
    return selectedName(options, code) ?? code
  })

  const handleProvinceChange = (code: string) => {
    // Base UI 1.9.0 的 Select 点选已选项时也会无条件调用 onValueChange，
    // 这里先比较当前层级，避免无变化却让页面误以为用户动过地区而覆盖原路径。
    if (code === (value[0] ?? "")) return
    onChange(code.length === 0 ? [] : [code])
  }

  const handleCityChange = (code: string) => {
    const provinceCode = value[0]
    if (provinceCode === undefined) return
    if (code === (value[1] ?? "")) return
    onChange(code.length === 0 ? [provinceCode] : [provinceCode, code])
  }

  const handleDistrictChange = (code: string) => {
    const provinceCode = value[0]
    const cityCode = value[1]
    if (provinceCode === undefined || cityCode === undefined) return
    if (code === (value[2] ?? "")) return
    onChange(code.length === 0 ? [provinceCode, cityCode] : [provinceCode, cityCode, code])
  }

  const statusMessages = levelOptions.map((state, index) => {
    if (index >= levels) return null
    if (index > 0 && value[index - 1] === undefined) return null
    if (state.status === "error") {
      return (
        <span key={index} role="alert" className="flex items-center gap-2 ly-footnote text-destructive">
          {index === 0 ? "省级" : index === 1 ? "市级" : "区级"}地区加载失败。
          <Button type="button" variant="outline" size="sm" onClick={state.reload}>
            重试
          </Button>
        </span>
      )
    }
    if (state.status === "ready" && state.items.length === 0) {
      return (
        <span key={index} className="ly-footnote text-muted-foreground">
          {index === 0 ? "暂无省级地区数据。" : index === 1 ? "该省暂无可选市级地区。" : "该市暂无可选区级地区。"}
        </span>
      )
    }
    return null
  })

  return (
    <div className="space-y-2">
      <Grid min={levels === 3 ? 156 : 216} gap="sm" className="cspms-field-grid">
        <Select<string>
          value={value[0] ?? ""}
          items={province.items.map((option) => ({ value: option.code, label: option.name }))}
          onValueChange={(code) => handleProvinceChange(code ?? "")}
        >
          <SelectTrigger
            id={id}
            aria-label="地区 省级"
            className={levels === 1 ? "col-span-full w-full" : "w-full"}
            disabled={province.status === "loading"}
          >
            <SelectValue>
              {selectedName(province.items, value[0]) ??
                placeholderFor(0, province, true)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {province.items.map((option) => (
              <SelectItem key={option.code} value={option.code}>
                {option.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {levels >= 2 ? (
          <Select<string>
            value={value[1] ?? ""}
            items={city.items.map((option) => ({ value: option.code, label: option.name }))}
            onValueChange={(code) => handleCityChange(code ?? "")}
          >
            <SelectTrigger
              aria-label="地区 市级"
              className="w-full"
              disabled={value[0] === undefined || city.status === "loading"}
            >
              <SelectValue>
                {selectedName(city.items, value[1]) ??
                  placeholderFor(1, city, value[0] !== undefined)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {city.items.map((option) => (
                <SelectItem key={option.code} value={option.code}>
                  {option.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}

        {levels >= 3 ? (
          <Select<string>
            value={value[2] ?? ""}
            items={district.items.map((option) => ({ value: option.code, label: option.name }))}
            onValueChange={(code) => handleDistrictChange(code ?? "")}
          >
            <SelectTrigger
              aria-label="地区 区级"
              className="w-full"
              disabled={value[1] === undefined || district.status === "loading"}
            >
              <SelectValue>
                {selectedName(district.items, value[2]) ??
                  placeholderFor(2, district, value[1] !== undefined)}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {district.items.map((option) => (
                <SelectItem key={option.code} value={option.code}>
                  {option.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </Grid>

      {statusMessages}

      {value.length > 0 ? (
        <p className="ly-footnote text-foreground">已选地区：{selectedNames.join(" / ")}</p>
      ) : null}
      {legacyText ? (
        <p className="ly-footnote text-muted-foreground">原地区文本：{legacyText}（只读，保存不会修改）</p>
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <p className="ly-footnote text-muted-foreground">
          {fixedLevel === undefined
            ? "选择到省、市、区任一级即可保存；换上级会清空下级。"
            : `须选择到${levelName}；换上级会清空下级。`}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={value.length === 0}
          onClick={() => onChange([])}
        >
          清空
        </Button>
      </div>
    </div>
  )
}
