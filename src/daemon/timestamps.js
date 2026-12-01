/**
 * Starts each line written to the stream with the time, so that the daemon's
 * log can be lined up with the server's.
 * @param {NodeJS.WriteStream} stream
 */
export function timestampLines(stream) {
    const write = stream.write.bind(stream);
    let at_line_start = true;

    stream.write = /** @type {typeof stream.write} */ (
        (chunk, ...rest) => {
            const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();
            const stamp = `${new Date().toISOString()} `;
            const stamped = text
                .split('\n')
                .map((line, i) => ((i > 0 || at_line_start) && line ? stamp + line : line))
                .join('\n');
            if (text) at_line_start = text.endsWith('\n');

            return write(stamped, ...rest);
        }
    );
}
