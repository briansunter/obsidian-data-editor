export function globToRegex(glob: string): RegExp {
	let s = glob;
	s = s.replace(/[.+^${}()|[\]\\]/g, "\\$&");
	s = s.replace(/\*\*/g, "__DBLSTAR__");
	s = s.replace(/\*/g, "[^/]*");
	s = s.replace(/__DBLSTAR__/g, ".*");
	s = s.replace(/\?/g, ".");
	return new RegExp(`^${s}$`);
}
