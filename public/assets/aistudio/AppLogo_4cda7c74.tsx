interface AppLogoProps {
  className?: string;
}

export function AppLogo({ className = 'w-44' }: AppLogoProps) {
  return (
    <img
      src="/ost360-logo.png"
      alt="OST Business360"
      className={`h-auto max-w-full ${className}`}
    />
  );
}
