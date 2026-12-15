/**
 * The microphone of a conversation with Mo, off the main thread: raw samples
 * in blocks of 1024 (about 20 ms), posted to components/mo/use-conversation.ts.
 * Nothing is kept here. A file of its own because the page's security policy
 * only allows scripts served by the app.
 */
class MoMic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(1024);
    this.filled = 0;
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    for (let at = 0; at < channel.length;) {
      const take = Math.min(channel.length - at, this.block.length - this.filled);
      this.block.set(channel.subarray(at, at + take), this.filled);
      at += take;
      this.filled += take;
      if (this.filled === this.block.length) {
        this.port.postMessage(this.block, [this.block.buffer]);
        this.block = new Float32Array(1024);
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor("mo-mic", MoMic);
