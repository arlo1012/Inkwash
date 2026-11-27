import {
  AdjustmentsHorizontalIcon,
  BoltIcon,
  CpuChipIcon,
  FolderOpenIcon,
  PaintBrushIcon,
  ShieldCheckIcon,
  TagIcon,
  UserCircleIcon,
} from '@heroicons/react/24/outline';
import type { SettingsIconComponent } from './SettingsPrimitives';

export type SettingsPanelId =
  'providers' | 'policy' | 'thresholds' | 'workspace' | 'entities' | 'appearance' | 'account';

export interface SettingsPanelConfig {
  id: SettingsPanelId;
  label: string;
  description: string;
  icon: SettingsIconComponent;
}

export const PANEL_GROUPS: { label: string; panels: SettingsPanelConfig[] }[] = [
  {
    label: '核心业务',
    panels: [
      {
        id: 'providers',
        label: '模型供应商',
        description: '管理对话模型接口、协议格式与本地 API Key（仅存本机浏览器）。',
        icon: CpuChipIcon,
      },
      {
        id: 'policy',
        label: '去味策略与循环',
        description: '配置处理模式、目标档位与协作助手的自动化步数与审批方式。',
        icon: BoltIcon,
      },
      {
        id: 'thresholds',
        label: '阈值与精修参数',
        description: '微调文章检测达标阈值、局部精修轮次及改写质量守卫。',
        icon: AdjustmentsHorizontalIcon,
      },
    ],
  },
  {
    label: '文稿与同步',
    panels: [
      {
        id: 'workspace',
        label: '本地同步与工作区',
        description: '管理本地文件/文件夹关联、隐藏工作区 (.deai-studio/)、写回策略与后缀过滤。',
        icon: FolderOpenIcon,
      },
      {
        id: 'entities',
        label: '专名保真词表',
        description: '维护项目共享与当前文件专属的关键人名、地名与术语，改写后自动核对缺失。',
        icon: TagIcon,
      },
    ],
  },
  {
    label: '偏好与账号',
    panels: [
      {
        id: 'appearance',
        label: '外观与界面',
        description: '切换浅色/深色主题与工作台显示偏好。',
        icon: PaintBrushIcon,
      },
      {
        id: 'account',
        label: '账号与隐私',
        description: '查看当前登录状态、可用登录方式与本地隐私说明。',
        icon: UserCircleIcon,
      },
    ],
  },
];

export const ALL_PANELS: SettingsPanelConfig[] = PANEL_GROUPS.flatMap((g) => g.panels);

export function findPanelConfig(id: SettingsPanelId): SettingsPanelConfig {
  return ALL_PANELS.find((p) => p.id === id) ?? ALL_PANELS[0]!;
}

export interface SearchableSetting {
  title: string;
  description: string;
  panel: SettingsPanelId;
  icon: SettingsIconComponent;
}

export const SEARCHABLE_SETTINGS: SearchableSetting[] = [
  {
    title: 'API Key 与供应商端点',
    description: '配置 自定义代理、OpenAI、Anthropic、Gemini、DeepSeek、Ollama 等端点',
    panel: 'providers',
    icon: CpuChipIcon,
  },
  {
    title: '接口协议格式 (Wire Format)',
    description: '切换 Chat Completions、Responses、Messages、Gemini 或降级协议',
    panel: 'providers',
    icon: CpuChipIcon,
  },
  {
    title: '去味处理模式',
    description: '引擎自动处理、助手优先兜底、仅对话助手自改',
    panel: 'policy',
    icon: BoltIcon,
  },
  {
    title: '优化目标档位',
    description: '全绿严格、均衡自然、宽松润色、仅检测不改写',
    panel: 'policy',
    icon: BoltIcon,
  },
  {
    title: '步进审批 / 全自动闭环',
    description: '控制助手在修改正文或调用引擎前是否暂停确认',
    panel: 'policy',
    icon: ShieldCheckIcon,
  },
  {
    title: '单轮自动步数（默认不限）',
    description: '让助手自行决定何时结束，或为单轮设置步数上限',
    panel: 'policy',
    icon: ShieldCheckIcon,
  },
  {
    title: '修改后自动复检',
    description: '手动编辑保存或引擎精修完成后自动重新检测',
    panel: 'policy',
    icon: ShieldCheckIcon,
  },
  {
    title: '检测达标阈值与精修轮次',
    description: '调整整段与短窗阈值、候选择优数、微段合并开关',
    panel: 'thresholds',
    icon: AdjustmentsHorizontalIcon,
  },
  {
    title: '本地文件同步与 .deai-studio 隐藏工作区',
    description: '设置手动/自动写回磁盘、隐藏工作区落盘与目录后缀过滤',
    panel: 'workspace',
    icon: FolderOpenIcon,
  },
  {
    title: '人物/专名保真词表',
    description: '添加需要保护的角色名、专有名词以防改写遗漏',
    panel: 'entities',
    icon: TagIcon,
  },
  {
    title: '深色 / 浅色外观',
    description: '切换 Stone 主题浅色、深色或跟随系统',
    panel: 'appearance',
    icon: PaintBrushIcon,
  },
  {
    title: '登录状态与隐私',
    description: '查看账号来源、退出登录与本地存储声明',
    panel: 'account',
    icon: UserCircleIcon,
  },
];
