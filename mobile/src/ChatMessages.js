import React, {memo, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {FlatList, Pressable, StyleSheet, Text, View} from 'react-native';
import {calendar, clock, delivery, newIncoming} from './ChatContent';
import {ChatButton, ChatIcon, colors} from './ChatVisuals';

// In an inverted list, offset zero is the newest message. Native scroll
// anchoring keeps the visible bubble in place when a new row is inserted.
const anchor = {minIndexForVisible: 0, autoscrollToTopThreshold: 48};
const keyForMessage = message => String(message.id);

const Bubble = memo(function Bubble({message, mine, date, index, onSelect, onRestore}) {
  const failed = mine && message.status === 'failed';
  const sending = mine && message.status === 'sending';
  const dark = mine && !failed;
  const status = delivery(message);
  const time = clock(message.createdAt);
  const quote = /^> ([AB]) · ([^\n]+)\n([\s\S]+)$/.exec(message.text);
  const label = [mine ? 'Vos' : 'Placa ' + message.from, message.text, time, mine ? status.text : null]
    .filter(Boolean).join('. ');
  const select = () => onSelect(message);
  return (
    <View>
      {date ? <View style={styles.day}>
        <Text style={styles.dayText}>{date}</Text>
      </View> : null}
      <View style={[styles.bubble, mine ? styles.mine : styles.theirs, failed && styles.failed]}>
        <Pressable testID={'chat-message-' + index} accessibilityRole="button" accessibilityLabel={label}
          accessibilityHint="Abre las opciones para responder o copiar el mensaje"
          onPress={select} onLongPress={select}
          style={({pressed}) => [styles.inside, pressed && styles.pressed]}>
          {quote ? <View style={[styles.quote, dark && styles.darkQuote]}>
            <Text style={[styles.quoteSource, dark && styles.light]}>Placa {quote[1]}</Text>
            <Text numberOfLines={3} style={[styles.quoteBody, dark && styles.light]}>{quote[2]}</Text>
          </View> : null}
          <Text style={[styles.body, dark && styles.white]}>{quote ? quote[3] : message.text}</Text>
          {sending && status.total > 0 ? (
            <View style={styles.track} accessibilityRole="progressbar" accessibilityLabel="Partes enviadas"
              accessibilityValue={{min: 0, max: status.total, now: status.current}}>
              <View style={[styles.progress, {width: (status.current / status.total) * 100 + '%'}]} />
            </View>
          ) : null}
          <View style={styles.meta}>
            <Text style={[styles.time, dark && styles.light]}>{time}</Text>
            {mine ? <Text style={[styles.delivery, failed ? styles.caution : styles.light]}>
              {status.text}
            </Text> : null}
            {mine && message.status === 'delivered'
              ? <ChatIcon name="check" size={15} color={colors.lime} /> : null}
          </View>
        </Pressable>
        {failed ? (
          <ChatButton testID={'chat-restore-' + index} title="Volver a editar" icon="reply"
            label="Recuperar este mensaje como borrador" compact style={styles.restore}
            onPress={() => onRestore(message)} />
        ) : null}
      </View>
    </View>
  );
});

function ChatMessages({messages, side, onSelect, onRestore}) {
  const list = useRef(null);
  const following = useRef(true);
  const dragging = useRef(false);
  const [away, setAway] = useState(false);
  const [unread, setUnread] = useState(0);
  const peer = side === 'A' ? 'B' : 'A';
  const newest = messages[messages.length - 1]?.id;
  const last = useRef(newest);
  const items = useMemo(() => messages.slice().reverse(), [messages]);

  useEffect(() => {
    if (newest === last.current) return;
    const incoming = newIncoming(messages, last.current, peer);
    last.current = newest;
    if (incoming && !following.current) setUnread(n => n + incoming);
  }, [messages, newest, peer]);

  const scroll = useCallback(({nativeEvent}) => {
    const near = nativeEvent.contentOffset.y <= 48;
    if (near !== following.current) {
      following.current = near;
      setAway(!near);
      if (near) setUnread(0);
    }
  }, []);

  const retainBottom = useCallback(() => {
    if (following.current && !dragging.current) {
      list.current?.scrollToOffset({offset: 0, animated: false});
    }
  }, []);

  const renderItem = useCallback(({item, index}) => (
    <Bubble message={item} index={index} mine={item.from === side}
      date={calendar(item.createdAt, items[index + 1]?.createdAt)}
      onSelect={onSelect} onRestore={onRestore} />
  ), [items, side, onSelect, onRestore]);

  const jumpLabel = unread > 0
    ? unread === 1 ? '1 mensaje nuevo' : unread + ' mensajes nuevos'
    : 'Ver lo último';

  return (
    <View style={styles.area}>
      <FlatList testID="chat-messages" ref={list} style={styles.list} inverted data={items}
        accessibilityLabel={'Conversación con la placa ' + peer}
        keyExtractor={keyForMessage} renderItem={renderItem}
        initialNumToRender={14} maxToRenderPerBatch={16} windowSize={9}
        maintainVisibleContentPosition={anchor} contentContainerStyle={styles.history}
        keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled" scrollEventThrottle={32}
        onScroll={scroll} onScrollBeginDrag={() => { dragging.current = true; }}
        onScrollEndDrag={event => { dragging.current = false; scroll(event); }}
        onContentSizeChange={retainBottom} onLayout={retainBottom} />
      {away ? (
        <ChatButton testID="chat-latest" label={jumpLabel} title={jumpLabel} icon="down"
          compact style={styles.jump} onPress={() => {
            list.current?.scrollToOffset({offset: 0, animated: true});
          }} />
      ) : null}
    </View>
  );
}

export default memo(ChatMessages);

const styles = StyleSheet.create({
  area: {flex: 1, minHeight: 0},
  list: {flex: 1},
  history: {paddingHorizontal: 13, paddingVertical: 12},
  day: {alignSelf: 'center', marginVertical: 10, paddingHorizontal: 13, paddingVertical: 5,
    backgroundColor: '#E1EAE1', borderRadius: 16},
  dayText: {fontSize: 12, color: '#405B4D', fontWeight: '600'},
  bubble: {maxWidth: '86%', minWidth: 77, borderRadius: 20, marginVertical: 4, borderWidth: 1},
  mine: {alignSelf: 'flex-end', backgroundColor: colors.green, borderColor: colors.green, borderBottomRightRadius: 5},
  theirs: {alignSelf: 'flex-start', backgroundColor: colors.white, borderColor: '#DCE6DD', borderBottomLeftRadius: 5},
  failed: {backgroundColor: colors.peach, borderColor: '#E4BAA8'},
  inside: {paddingHorizontal: 13, paddingTop: 10, paddingBottom: 8, minHeight: 48},
  pressed: {opacity: .72},
  body: {color: colors.ink, fontSize: 16, lineHeight: 23},
  white: {color: colors.white},
  quote: {borderLeftWidth: 3, borderLeftColor: colors.green, marginBottom: 6,
    backgroundColor: colors.muted, borderRadius: 7, paddingHorizontal: 10, paddingVertical: 6},
  darkQuote: {backgroundColor: '#074638', borderLeftColor: colors.lime},
  quoteSource: {fontSize: 12, fontWeight: '700', color: colors.green, marginBottom: 2},
  quoteBody: {fontSize: 14, lineHeight: 19, color: colors.secondary},
  meta: {flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 6, flexWrap: 'wrap', marginTop: 5},
  time: {fontSize: 12, lineHeight: 16, color: colors.secondary, fontVariant: ['tabular-nums']},
  delivery: {fontSize: 12, fontWeight: '500', lineHeight: 16, flexShrink: 1},
  caution: {color: colors.danger},
  light: {color: '#D5F0E2'},
  track: {height: 4, borderRadius: 2, backgroundColor: '#437C68', marginTop: 10, minWidth: 145, overflow: 'hidden'},
  progress: {height: 4, borderRadius: 2, backgroundColor: colors.lime},
  restore: {borderTopWidth: 1, borderColor: '#E4BAA8', borderRadius: 0},
  jump: {position: 'absolute', bottom: 9, alignSelf: 'center', elevation: 4, paddingHorizontal: 16,
    borderRadius: 23, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white},
});
