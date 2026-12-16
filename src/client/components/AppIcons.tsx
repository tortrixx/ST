import * as React from 'react';
import type { KubaiIconComponent, KubaiIconProps } from 'kubai-icons-react';

export interface KubaiLineProps extends KubaiIconProps {
  icon: KubaiIconComponent;
}

export const KubaiLine = React.forwardRef<SVGSVGElement, KubaiLineProps>(function KubaiLine(
  { icon: Icon, className, size = 16, strokeWidth = 1.75, trigger = 'auto', ...rest },
  ref,
) {
  return (
    <Icon
      ref={ref}
      size={size}
      strokeWidth={strokeWidth}
      trigger={trigger}
      className={className ? `st-kicon ${className}` : 'st-kicon'}
      {...rest}
    />
  );
});
