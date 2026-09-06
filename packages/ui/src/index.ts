/**
 * `@jeiger/ui` — the component base shared by `apps/web` (consumer),
 * `apps/business` (dashboard) and `apps/admin` (Super Admin).
 *
 * These are the shadcn/ui primitives, kept as source in the repository rather
 * than pulled from a runtime dependency, styled through the tokens in
 * `@jeiger/config/tailwind/preset.css` so that a Super Admin brand or radius
 * override reaches all three surfaces without a rebuild.
 *
 * Scope: presentation and accessibility only. No data fetching, no feature
 * gating — a component never decides whether the user may do something; that
 * is the `can()` Decision from `@jeiger/contracts`, resolved by the caller.
 *
 * The stylesheet is a separate export:
 *
 *   @import '@jeiger/ui/styles.css';
 */

export { cn, type ClassValue } from './lib/cn.js';

export { Button, buttonVariants, type ButtonProps } from './components/button.js';
export {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from './components/card.js';
export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  type DialogContentProps,
} from './components/dialog.js';
export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetPortal,
  SheetTitle,
  SheetTrigger,
  type SheetContentProps,
} from './components/sheet.js';
export {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  useFormField,
} from './components/form.js';
export { Toaster, toast, type ToasterProps } from './components/toast.js';
export { Skeleton, type SkeletonProps } from './components/skeleton.js';
export { Tabs, TabsContent, TabsList, TabsTrigger } from './components/tabs.js';
export {
  DataTable,
  createColumnHelper,
  flexRender,
  tableFeatures,
  useTable,
  type ColumnDef,
  type DataTableProps,
  type ReactTable,
  type RowData,
  type TableFeatures,
} from './components/data-table.js';
