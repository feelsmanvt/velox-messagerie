// Icônes d'interface : jeu au trait cohérent (Lucide), à la place des emojis.
// Les emojis restent réservés au contenu (réactions, messages, statuts personnalisés).
import {
  Swords, Snail, Printer, CalendarPlus, ChevronLeft, Cake, Target, Rabbit,
  ArrowDown, CalendarSearch, Crop, Type, Undo2, Redo2, ImageOff, Grid2x2,   AlarmClock, ArrowLeft, Pause, FlaskConical, ArrowLeftRight, AtSign, Forward, Ban, GripVertical, Bot, Ticket, BarChart3, Bell, BellOff, Bookmark, Calendar, Camera, Check, ChevronDown, ChevronRight, Medal, History, ListFilter, Tag,
  CircleHelp, Clock, Code, Compass, Copy, Crown, Download, Eye, EyeOff, File, Flag, Flame, Folder, FolderOpen, FolderPlus, Gamepad2,
  Gift, Globe, Hash, Headphones, HeadphoneOff, Image, Inbox, Info, Keyboard, Languages, Link, Lock, LogOut, Mail,
  Megaphone, Menu, MessageSquare, MessagesSquare, Mic, MicOff, Monitor, MonitorOff, Moon, MoreHorizontal, Palette,
  Paperclip, Pencil, PictureInPicture2, Play, AudioLines, Maximize2, Phone, PhoneOff, Pin, Plus, Reply, RotateCw, ScrollText, Search, Send, Settings, Shield,
  ShieldAlert, Smartphone, SwitchCamera, Star, Smile, Snowflake, Sparkles, Square, Sticker, Sun, Timer, Trash2, Trophy, Unlock, Upload, User,
  UserMinus, UserPlus, Users, Accessibility, BadgeCheck, Speaker, Gem, Video, VideoOff, Volume2, VolumeX, Wifi, WifiOff, Loader2, Wrench, X, Zap, Rocket, Webhook, Rss, KeyRound, Plug, ZoomIn, ZoomOut, Fullscreen, Minimize2, Bold, Italic, Underline, Strikethrough, AlignLeft, AlignCenter, AlignRight, List, ListOrdered, ALargeSmall, RemoveFormatting,
  Hand, Radio, ShoppingBag, StickyNote, Gavel, TrendingUp, Music, LayoutTemplate, Puzzle, Terminal, CalendarDays, ShieldCheck, Package, AppWindow, FileText, MessageCircle, Link2, PanelLeft, PanelRight, Columns2, Heading1, Heading2, Quote, ListTodo, Table, CodeXml, SquareKanban, Delete, IdCard, QrCode, ScanLine, Share2, Flashlight, DoorClosed, UserX, FingerprintPattern, Laptop, HardDrive, Tv, Presentation, Shapes, SkipForward, SkipBack, Eraser, Highlighter, MousePointer2, Circle, Minus, Grid3x3, ImageDown, LayoutGrid, BookOpen, Handshake, Hourglass, Heart, Archive, type LucideProps,
  Layers, FolderGit2, ExternalLink,
  NotebookPen, Coins, Store, RefreshCw, Bug, Lightbulb, ChevronUp,
} from 'lucide-react';

const icons = {
  swords: Swords, snail: Snail, printer: Printer, calendarPlus: CalendarPlus,
  cake: Cake, target: Target, hare: Rabbit,
  gallery: LayoutGrid, book: BookOpen, handshake: Handshake, hourglass: Hourglass, heart: Heart, archive: Archive,
  tv: Tv, board: Presentation, shapes: Shapes, skipForward: SkipForward, skipBack: SkipBack, eraser: Eraser, highlighter: Highlighter, pointer: MousePointer2, circle: Circle, minus: Minus, grid: Grid3x3, imageDown: ImageDown,
  arrowDown: ArrowDown, dateSearch: CalendarSearch, crop: Crop, textTool: Type, undo: Undo2, redo: Redo2, imageOff: ImageOff, blur: Grid2x2, checklist: ListTodo, left: ChevronLeft,
  door: DoorClosed, userX: UserX, fingerprint: FingerprintPattern, laptop: Laptop, hardDrive: HardDrive,
  idCard: IdCard, qrCode: QrCode, scan: ScanLine, share: Share2, flashlight: Flashlight,
  bold: Bold, italic: Italic, underline: Underline, strike: Strikethrough, alignLeft: AlignLeft, alignCenter: AlignCenter, alignRight: AlignRight,
  list: List, listOrdered: ListOrdered, textSize: ALargeSmall, clearFormat: RemoveFormatting,
  folderGit: FolderGit2, external: ExternalLink, bug: Bug, bulb: Lightbulb, up: ChevronUp, coins: Coins, store: Store, sync: RefreshCw, layers: Layers, notebook: NotebookPen, back: ArrowLeft, pause: Pause,
  hand: Hand, stage: Radio, shop: ShoppingBag, note: StickyNote, gavel: Gavel, stats: TrendingUp, music: Music, template: LayoutTemplate,
  puzzle: Puzzle, terminal: Terminal, calendarDays: CalendarDays, shieldCheck: ShieldCheck, package: Package, appWindow: AppWindow, fileText: FileText, comment: MessageCircle, link2: Link2, panelLeft: PanelLeft, panelRight: PanelRight, columns: Columns2, h1: Heading1, h2: Heading2, quote: Quote, todo: ListTodo, table: Table, codeBlock: CodeXml, kanban: SquareKanban, erase: Delete,
  alarm: AlarmClock, flask: FlaskConical, switch: ArrowLeftRight, forward: Forward, at: AtSign, chart: BarChart3, bell: Bell, bellOff: BellOff, bookmark: Bookmark, calendar: Calendar,
  camera: Camera, flipCam: SwitchCamera, medal: Medal, history: History, filter: ListFilter, tag: Tag, Tag, check: Check, down: ChevronDown, right: ChevronRight, help: CircleHelp, clock: Clock, code: Code,
  compass: Compass, copy: Copy, crown: Crown, download: Download, eye: Eye, eyeOff: EyeOff, file: File, flag: Flag,
  flame: Flame, folder: Folder, folderOpen: FolderOpen, folderPlus: FolderPlus, game: Gamepad2, gift: Gift, globe: Globe, hash: Hash, headphones: Headphones,
  deafened: HeadphoneOff, image: Image, inbox: Inbox, info: Info, keyboard: Keyboard, translate: Languages, link: Link,
  lock: Lock, logout: LogOut, mail: Mail, megaphone: Megaphone, menu: Menu, message: MessageSquare,
  thread: MessagesSquare, mic: Mic, micOff: MicOff, screen: Monitor, screenOff: MonitorOff, moon: Moon,
  more: MoreHorizontal, palette: Palette, clip: Paperclip, edit: Pencil, phone: Phone, hangup: PhoneOff, wifi: Wifi, wifiOff: WifiOff, loader: Loader2, pin: Pin,
  plus: Plus, reply: Reply, retry: RotateCw, rules: ScrollText, search: Search, send: Send, settings: Settings,
  shield: Shield, ban: Ban, grip: GripVertical, bot: Bot, ticket: Ticket, phoneDevice: Smartphone, alert: ShieldAlert, smile: Smile, frozen: Snowflake, sparkles: Sparkles, stop: Square, star: Star, sticker: Sticker,
  sun: Sun, timer: Timer, trash: Trash2, trophy: Trophy, unlock: Unlock, upload: Upload, user: User,
  userMinus: UserMinus, userPlus: UserPlus, users: Users, video: Video, videoOff: VideoOff, volume: Volume2,
  accessibility: Accessibility, gem: Gem, badgeCheck: BadgeCheck, speaker: Speaker, mute: VolumeX, pip: PictureInPicture2, play: Play, waves: AudioLines, expand: Maximize2, tools: Wrench, x: X, zap: Zap, rocket: Rocket, webhook: Webhook, rss: Rss, key: KeyRound, plug: Plug, zoomIn: ZoomIn, zoomOut: ZoomOut, fullscreen: Fullscreen, shrink: Minimize2,
} as const;

export type IconName = keyof typeof icons;

export function Ic({ n, className, ...rest }: { n: IconName } & LucideProps) {
  const C = icons[n];
  return <C className={className ? 'ico ' + className : 'ico'} data-icon={n} aria-hidden="true" {...rest} />;
}
