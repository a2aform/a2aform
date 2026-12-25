import type React from "react";
import type { ContributionStatus } from "@a2aform/contracts";
import type { SupportedLocale } from "../i18n";

export type UiCaseStatus =
  | "DRAFT"
  | "AWAITING_CONFIRMATION"
  | "SUBMITTED"
  | "NEEDS_INFO"
  | "ACCEPTED"
  | "WITHDRAWN";

export type UiTone = "info" | "success" | "attention" | "danger";
export type UiBadgeTone = "neutral" | UiTone;

export interface BadgeProps {
  tone?: UiBadgeTone;
  icon?: string;
  children: React.ReactNode;
  className?: string;
  testId?: string;
}

export interface ContributionStatusBadgeProps {
  status: ContributionStatus;
  testId?: string | null;
}

export type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "md" | "sm";
  loading?: boolean;
}

export interface StatusBadgeProps {
  testId?: string | null;
  status: UiCaseStatus;
  label?: string;
}

export interface AlertBannerProps {
  tone: UiTone;
  title: string;
  children?: React.ReactNode;
  actions?: React.ReactNode;
  role?: "alert" | "status" | "region";
  focusRef?: React.RefObject<HTMLDivElement | null>;
}

export interface CardProps {
  title?: string;
  subtitle?: string;
  muted?: boolean;
  actions?: React.ReactNode;
  children: React.ReactNode;
  id?: string;
}

export interface LanguageSwitcherProps {
  locale?: SupportedLocale;
  onChange?: (next: SupportedLocale) => void;
}

export interface UiIssue {
  key?: string;
  code: string;
  severity: "BLOCKING" | "WARNING";
  message: string;
  suggestion: string;
  fieldLabel?: string;
}

export interface IssueSummaryProps {
  issues: UiIssue[];
  summaryRef?: React.RefObject<HTMLDivElement | null>;
  onJumpToField?: (key: string) => void;
  onQuickAction?: (issue: UiIssue) => void;
  quickActionLabel?: (issue: UiIssue) => string | null;
}

export interface UiDiffRow {
  key: string;
  label: string;
  currentValue: string;
  incomingValue: string;
  selected: boolean;
  isOverwrite: boolean;
}

export interface DiffTableProps {
  rows: UiDiffRow[];
  selectable?: boolean;
  onToggleRow?: (key: string, selected: boolean) => void;
  currentHeader: string;
  incomingHeader: string;
  fieldHeader: string;
  selectHeader?: string;
}

export interface UiReceipt {
  receiptId: string;
  version: number;
  submittedAt: string;
  round?: number;
}

export interface ReceiptCardProps {
  receipt: UiReceipt;
  roundLabel?: string;
  onCopyId?: (receiptId: string) => void;
}

export interface UiAttachmentPreview {
  key: string;
  attachmentId: string;
  fileName: string;
  mediaType?: string;
  sizeBytes?: number;
  detectedNumber?: string;
  previewText?: string;
}

export interface ModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  returnFocusTo?: HTMLElement | null;
}

export interface AppShellProps {
  orgName: string;
  domain?: string;
  title: string;
  navItems?: Array<{
    id: string;
    label: string;
    active?: boolean;
    onClick: () => void;
  }>;
  userLabel?: string;
  onSignOut?: () => void;
  liveAnnouncement?: string;
  narrow?: boolean;
  children: React.ReactNode;
}
