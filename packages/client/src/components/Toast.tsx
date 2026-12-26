import * as React from 'react';
import { X } from 'lucide-react';
import { JSX } from 'react/jsx-runtime';
import * as RadixToast from '@radix-ui/react-toast';
import { NotificationSeverity } from '~/common';
import { useToast, useLocalize } from '~/hooks';
import { cn } from '~/utils';

/**
 * Shared by the app shell and undocked artifacts window so toast viewport
 * positioning stays in sync between both hosts. It starts below the 3.25rem chat
 * header, so a toast never covers the model chip or the menu it may point at.
 */
const ToastViewport: React.ForwardRefExoticComponent<
  RadixToast.ToastViewportProps & React.RefAttributes<HTMLOListElement>
> = React.forwardRef<
  React.ElementRef<typeof RadixToast.Viewport>,
  React.ComponentPropsWithoutRef<typeof RadixToast.Viewport>
>(({ className, ...props }, ref) => (
  <RadixToast.Viewport
    ref={ref}
    className={cn(
      'pointer-events-none fixed inset-x-0 top-[3.25rem] z-[1000] mx-auto my-2 flex max-w-[560px] flex-col items-stretch justify-start',
      className,
    )}
    {...props}
  />
));
ToastViewport.displayName = RadixToast.Viewport.displayName;

export function Toast(): JSX.Element {
  const { toast, onOpenChange } = useToast();
  const localize = useLocalize();
  const persistent = toast.duration === Infinity;
  const severityClassName = {
    [NotificationSeverity.INFO]: 'border-status-info-strong bg-status-info-strong',
    [NotificationSeverity.SUCCESS]: 'border-status-success-strong bg-status-success-strong',
    [NotificationSeverity.WARNING]: 'border-status-warning-strong bg-status-warning-strong',
    [NotificationSeverity.ERROR]: 'border-status-error-strong bg-status-error-strong',
  };

  return (
    <RadixToast.Root
      key={toast.id}
      open={toast.open}
      onOpenChange={(open) => onOpenChange(open, toast.id)}
      duration={toast.duration}
      className="toast-root mb-0"
      style={{ minHeight: '74px' }}
    >
      <div className="w-full p-1 text-center md:w-auto md:text-justify">
        <div
          className={`alert-root text-text-on-status border-border-light pointer-events-auto inline-flex flex-row gap-2 rounded-md border px-3 py-2 font-bold ${
            severityClassName[toast.severity]
          }`}
        >
          {toast.showIcon && (
            <div className="mt-1 shrink-0 grow-0">
              <svg
                stroke="currentColor"
                fill="none"
                strokeWidth="2"
                viewBox="0 0 24 24"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="icon-sm"
                height="1em"
                width="1em"
                xmlns="http://www.w3.org/2000/svg"
              >
                <polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
            </div>
          )}
          <RadixToast.Description className="flex-1 justify-center gap-2">
            <div className="text-start whitespace-pre-wrap">{toast.message}</div>
          </RadixToast.Description>
          {toast.action && (
            <RadixToast.Action
              altText={toast.action.label}
              onClick={toast.action.onClick}
              data-testid="toast-action"
              className="ms-2 inline-flex min-h-[40px] shrink-0 grow-0 items-center justify-center self-center rounded-md border border-current px-3 text-sm font-bold underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-current focus-visible:outline-hidden pointer-coarse:min-h-11"
            >
              {toast.action.label}
            </RadixToast.Action>
          )}
          {persistent && (
            <RadixToast.Close
              aria-label={localize('com_ui_close')}
              className="ms-2 inline-flex shrink-0 grow-0 items-center justify-center self-center rounded-sm opacity-80 transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-current focus-visible:outline-hidden"
            >
              <X className="h-4 w-4" strokeWidth={3} />
            </RadixToast.Close>
          )}
        </div>
      </div>
    </RadixToast.Root>
  );
}
export { ToastViewport };
