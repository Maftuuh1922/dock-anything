# frozen_string_literal: true

# DockAnything Ruby SDK — Zero Dependencies, Zero Containers.
#
# Uses Ruby stdlib only (open3, json, net/http — zero gems even on Ruby 3.4+).
# Default mode spawns `dock rpc` over stdin/stdout (no server, no container).
# Pass `url: "http://127.0.0.1:8000"` to talk to a remote DockAnything HTTP server.

require 'json'
require 'net/http'
require 'open3'
require 'uri'

module DockAnything
  class Error < StandardError
    attr_reader :code

    def initialize(message, code: 'ERROR')
      super(message)
      @code = code
    end
  end

  class Document
    attr_reader :doc_id, :revision, :mode

    def initialize(client, doc_id, meta)
      @client = client
      @doc_id = doc_id
      @revision = meta['revision'] || 1
      @mode = meta['mode'] || 'editing'
    end

    def call(method, params = {})
      res = @client.call(method, params.merge(docId: @doc_id))
      @revision = res['revision'] if res.is_a?(Hash) && res.key?('revision')
      @mode = res['mode'] if res.is_a?(Hash) && method == 'doc.setMode'
      res
    end

    def stats = call('doc.stats')
    def set_mode(mode) = call('doc.setMode', mode: mode)
    def query_match(select:, require: 'all') = call('doc.query.match', select: select, require: require)
    def replace(target:, text:, change_mode: nil) = call('doc.replace', { target: target, text: text, changeMode: change_mode }.compact)
    def insert(text: nil, markdown: nil, html: nil, style: nil, position: 'after') = call('doc.insert', { text: text, markdown: markdown, html: html, style: style, position: position }.compact)
    def list_tracked_changes = call('doc.trackChanges.list')['items']
    def decide_tracked_change(id:, decision:) = call('doc.trackChanges.decide', id: id, decision: decision)
    def add_comment(text:, block_id: nil, author: nil) = call('doc.comments.add', { text: text, blockId: block_id, author: author }.compact)
    def reply_comment(comment_id:, text:, author: nil) = call('doc.comments.reply', { commentId: comment_id, text: text, author: author }.compact)
    def create_field(block_id:, tag:, alias_name: nil, lock: 'unlocked') = call('doc.fields.create', { blockId: block_id, tag: tag, alias: alias_name, lock: lock }.compact)
    def set_field(tag:, value:, change_mode: nil) = call('doc.fields.set', { tag: tag, value: value, changeMode: change_mode }.compact)
    def set_watermark(text:, color: '#cbd5e1', opacity: 0.35) = call('doc.watermark.set', text: text, color: color, opacity: opacity)
    def export_text = call('doc.export', format: 'text')['content']
    def export_markdown = call('doc.export', format: 'markdown')['content']
    def render_template(data:, keep_unresolved: false) = call('doc.renderTemplate', data: data, keepUnresolved: keep_unresolved)
    def seal_sign(signer: nil, note: nil) = call('doc.seal.sign', { signer: signer, note: note }.compact)
    def seal_verify(public_key_pem: nil) = call('doc.seal.verify', { publicKeyPem: public_key_pem }.compact)
    def export_pdf = call('doc.export', format: 'pdf')['bytesBase64'].unpack1('m')
    def export_docx = call('doc.export', format: 'docx')['bytesBase64'].unpack1('m')
    def save(out:) = call('doc.save', out: File.expand_path(out))
    def close = call('doc.close')
  end

  class Client
    def initialize(url: nil, command: nil, author: 'DockAnything Ruby')
      @url = url&.chomp('/')
      @command = command || default_command
      @author = author
      @req_id = 0
      @stdin = @stdout = @stderr = @wait_thr = nil
    end

    def self.open(**kwargs)
      client = new(**kwargs)
      return client unless block_given?

      begin
        yield client
      ensure
        client.close
      end
    end

    def call(method, params = {})
      @req_id += 1
      payload = { jsonrpc: '2.0', id: @req_id, method: method, params: params }
      body = @url ? call_http(payload) : call_stdio(payload)
      if body['error']
        code = body.dig('error', 'data', 'code') || 'RPC_ERROR'
        raise Error.new(body.dig('error', 'message') || 'RPC error', code: code)
      end
      body['result']
    end

    def ping = call('system.ping')
    def capabilities = call('system.capabilities')

    def create(title: nil, paragraphs: nil, mode: 'editing')
      res = call('doc.create', { title: title, paragraphs: paragraphs, documentMode: mode, author: @author }.compact)
      Document.new(self, res['docId'], res)
    end

    def open(file, mode: 'editing')
      res = call('doc.open', file: File.expand_path(file), documentMode: mode, author: @author)
      Document.new(self, res['docId'], res)
    end

    def close
      return unless @stdin

      @stdin.close unless @stdin.closed?
      @stdout&.close unless @stdout&.closed?
      @stderr&.close unless @stderr&.closed?
      @wait_thr&.value
    ensure
      @stdin = @stdout = @stderr = @wait_thr = nil
    end

    private

    def default_command
      env_bin = ENV['DOCK_BIN']
      return [env_bin] if env_bin && !env_bin.empty? && File.exist?(env_bin)

      native_name = Gem.win_platform? ? 'dock-rpc.exe' : 'dock-rpc'
      sea_bin = File.expand_path("../../dist/#{native_name}", __dir__)
      return [sea_bin] if File.exist?(sea_bin) && File.executable?(sea_bin)

      repo_bin = File.expand_path('../../bin/dock.js', __dir__)
      return ['node', repo_bin, 'rpc'] if File.exist?(repo_bin)

      ['dock', 'rpc']
    end

    def ensure_proc
      return if @stdin && !@stdin.closed?

      @stdin, @stdout, @stderr, @wait_thr = Open3.popen3(*@command)
    end

    def call_stdio(payload)
      ensure_proc
      @stdin.puts(JSON.generate(payload))
      @stdin.flush
      line = @stdout.gets
      raise Error, "dock rpc exited: #{@stderr.read}" unless line

      JSON.parse(line)
    end

    def call_http(payload)
      uri = URI("#{@url}/api/v1/doc-api")
      req = Net::HTTP::Post.new(uri, 'Content-Type' => 'application/json')
      req.body = JSON.generate(payload)
      res = Net::HTTP.start(uri.hostname, uri.port, use_ssl: uri.scheme == 'https') { |h| h.request(req) }
      JSON.parse(res.body)
    end
  end
end
