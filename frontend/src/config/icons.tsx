import type { ReactNode } from 'react'
import glyphs from './materialGlyphs.json'

export type IconName = keyof typeof glyphs

/** Codepoints come from the original subset font, including supplementary glyphs. */
export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <span className="material-icon" style={{ fontSize: size }} aria-hidden="true">{String.fromCodePoint(glyphs[name])}</span>
}

export const ICONS: Record<string, ReactNode> = {
  dashboard: <Icon name="dashboard_outlined" />,
  tasks: <Icon name="inbox_outlined" />,
  chat: <Icon name="forum_outlined" />,
  sales: <Icon name="storefront_outlined" />,
  factory: <Icon name="precision_manufacturing_outlined" />,
  cart: <Icon name="shopping_cart_outlined" />,
  warehouse: <Icon name="warehouse_outlined" />,
  catalog: <Icon name="category_outlined" />,
  chart: <Icon name="bar_chart_outlined" />,
  comms: <Icon name="campaign_outlined" />,
  shield: <Icon name="admin_panel_settings_outlined" />,
  engineering: <Icon name="engineering_outlined" />,
}
