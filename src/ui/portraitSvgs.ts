import { svgUse } from './svgSpriteSheet';

export const SKIER_PORTRAIT_SVGS: Readonly<Record<string, string>> = {
  fox: svgUse('sg-sym-skier-fox'),
  badger: svgUse('sg-sym-skier-badger'),
  jackalope: svgUse('sg-sym-skier-jackalope'),
  gnome: svgUse('sg-sym-skier-gnome'),
  nutcracker: svgUse('sg-sym-skier-nutcracker'),
  clockwork: svgUse('sg-sym-skier-clockwork'),
};

export function getSkierPortraitSvg(variant: string): string {
  return SKIER_PORTRAIT_SVGS[variant] ?? SKIER_PORTRAIT_SVGS.fox!;
}
