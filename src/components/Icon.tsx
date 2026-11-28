import { useEffect, useRef } from "react";
import { setIcon } from "obsidian";

interface IconProps {
	name: string;
	className?: string;
	label?: string;
}

export function Icon({ name, className, label }: IconProps) {
	const ref = useRef<HTMLSpanElement>(null);
	useEffect(() => {
		if (ref.current) setIcon(ref.current, name);
	}, [name]);
	return (
		<span ref={ref} className={className} title={label} role={label ? "img" : undefined}
			aria-label={label} aria-hidden={label ? undefined : true} />
	);
}
