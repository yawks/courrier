import {
  BriefcaseBusiness,
  FolderClosed,
  Globe,
  GraduationCap,
  Heart,
  House,
  Sparkles,
  Star,
  Tag,
  Users,
} from 'lucide-react';

export const SOURCE_ICONS_KEY = 'courrier:mail-source-icons';
export const sourceIcons = {
  work: BriefcaseBusiness,
  home: House,
  team: Users,
  school: GraduationCap,
  heart: Heart,
  star: Star,
  globe: Globe,
  sparkles: Sparkles,
  folder: FolderClosed,
  tag: Tag,
};
export type SourceIcon = keyof typeof sourceIcons;
export type SourceIconValue = SourceIcon | { png: string };
export type SourceIcons = Partial<Record<string, SourceIconValue>>;

export function MailSourceIcon({
  value,
  fallback,
  size = 18,
}: {
  value?: SourceIconValue;
  fallback?: string;
  size?: number;
}) {
  if (value && typeof value === 'object' && typeof value.png === 'string' && value.png.startsWith('data:image/png;base64,')) {
    const imgSize = Math.round(size * 1.22);
    return <img src={value.png} width={imgSize} height={imgSize} alt="" style={{ objectFit: 'contain' }} />;
  }
  const Icon = typeof value === 'string' && Object.hasOwn(sourceIcons, value) ? sourceIcons[value] : null;
  return Icon ? <Icon size={size} aria-hidden="true" /> : <>{fallback}</>;
}

export const SourceIcon = MailSourceIcon;
