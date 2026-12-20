export const runUrl = (id: string, tab = 'flow') => '/runs?' + new URLSearchParams({ case: id, tab });
