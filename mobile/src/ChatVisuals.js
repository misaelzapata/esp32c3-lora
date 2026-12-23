import React, {memo} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';

export const colors = {
  green: '#085744', dark: '#063F34', ink: '#132E25', lime: '#DAFE97',
  secondary: '#50695E', dim: '#64786F', white: '#FFFFFF', line: '#D6E3D9',
  mint: '#E5F2E9', paper: '#F0F5EF', muted: '#EDF3ED', sky: '#CEE9F0',
  danger: '#992E20', peach: '#FFF0E9', warning: '#78450F', sand: '#FFF4DA',
};

// The five strokes use the same 96-unit grid as the local LoRaPhone mark.
export const ChatMark = memo(function ChatMark({size = 36}) {
  const s = size / 96;
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants"
      style={{width: size, height: size, borderRadius: 26 * s, backgroundColor: colors.green}}>
      {[14, 38, 62, 38, 14].map((height, i) => (
        <View key={i} style={{
          position: 'absolute', top: (96 - height) / 2 * s, left: (16 + i * 14) * s,
          width: 8 * s, height: height * s, borderRadius: 4 * s, backgroundColor: colors.lime,
        }} />
      ))}
    </View>
  );
});

// Small native shapes keep all controls usable offline without an icon font.
export const ChatIcon = memo(function ChatIcon({name, color = colors.green, size = 20}) {
  const s = size / 24;
  const parts = [];
  function line(x, y, endX, endY, stroke = 2) {
    const length = Math.sqrt((endX - x) ** 2 + (endY - y) ** 2) + stroke * .55;
    parts.push(<View key={parts.length} style={{
      position: 'absolute', left: (x + endX - length) * s / 2, top: (y + endY - stroke) * s / 2,
      width: length * s, height: stroke * s, borderRadius: stroke * s / 2, backgroundColor: color,
      transform: [{rotate: Math.atan2(endY - y, endX - x) + 'rad'}],
    }} />);
  }
  function box(x, y, w, h, radius, fill = false) {
    parts.push(<View key={parts.length} style={{
      position: 'absolute', left: x * s, top: y * s, width: w * s, height: h * s,
      borderRadius: radius * s, borderWidth: fill ? 0 : 2 * s,
      borderColor: color, backgroundColor: fill ? color : 'transparent',
    }} />);
  }
  switch (name) {
    case 'devices':
      box(2, 2, 8.5, 8.5, 2.5); box(13.5, 2, 8.5, 8.5, 2.5);
      box(2, 13.5, 8.5, 8.5, 2.5); box(13.5, 13.5, 8.5, 8.5, 4.3, true);
      break;
    case 'more':
      for (const y of [3, 10, 17]) box(10, y, 4, 4, 2, true);
      break;
    case 'scan':
    case 'qr':
      box(2, 2, 8, 8, 1); box(14, 2, 8, 8, 1); box(2, 14, 8, 8, 1);
      for (const [x, y] of [[13, 13], [13, 19], [16, 16], [19, 13], [19, 19]]) box(x, y, 3, 3, .5, true);
      break;
    case 'lock':
      parts.push(<View key="arch" style={{
        position: 'absolute', left: 6.5 * s, top: 1.5 * s, width: 11 * s, height: 10 * s,
        borderWidth: 2 * s, borderBottomWidth: 0, borderTopLeftRadius: 6 * s, borderTopRightRadius: 6 * s,
        borderColor: color,
      }} />);
      box(3, 9, 18, 14, 3); line(12, 14.5, 12, 17.5);
      break;
    case 'close':
      line(5, 5, 19, 19); line(5, 19, 19, 5);
      break;
    case 'send':
      line(12, 21, 12, 3, 2.5); line(4, 11, 12, 3, 2.5); line(12, 3, 20, 11, 2.5);
      break;
    case 'down':
      line(12, 3, 12, 21); line(5, 14, 12, 21); line(12, 21, 19, 14);
      break;
    case 'copy':
      box(8, 8, 14, 14, 3); line(4, 16, 2.5, 16); line(2.5, 16, 2.5, 3);
      line(2.5, 3, 16, 3); line(16, 3, 16, 5);
      break;
    case 'reply':
      line(9, 4, 3, 10); line(3, 10, 9, 16); line(3, 10, 15, 10);
      line(15, 10, 19, 12); line(19, 12, 21, 16); line(21, 16, 21, 20);
      break;
    case 'delete':
      box(5, 6, 14, 16, 2.5); line(3, 6, 21, 6); line(9, 2.5, 15, 2.5);
      line(10, 11, 10, 17, 1.6); line(14, 11, 14, 17, 1.6);
      break;
    case 'check':
      line(3, 12, 9, 18); line(9, 18, 21, 5);
      break;
    case 'next':
      line(9, 5, 16, 12); line(16, 12, 9, 19);
      break;
  }
  return <View accessible={false} importantForAccessibility="no-hide-descendants"
    pointerEvents="none" style={{width: size, height: size}}>{parts}</View>;
});

export function ChatButton({title, icon, label, onPress, disabled = false, tone = 'plain',
  style, testID, compact = false, selected, children}) {
  const color = tone === 'primary' ? colors.white :
    tone === 'danger' ? colors.danger : tone === 'light' ? colors.dark : colors.green;
  return (
    <Pressable testID={testID} onPress={onPress} disabled={disabled} accessibilityRole="button"
      accessibilityLabel={label || title} accessibilityState={{disabled, selected}}
      style={({pressed}) => [
        styles.button, styles[tone], compact && styles.compact, style,
        disabled && styles.disabled, pressed && !disabled && styles.pressed,
      ]}>
      {icon && <ChatIcon name={icon} color={color} size={compact ? 17 : 20} />}
      {title ? <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={.86}
        style={[styles.buttonText, compact && styles.compactText, {color}]}>{title}</Text> : null}
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7,
    minHeight: 48, minWidth: 44, borderRadius: 15, paddingHorizontal: 15,
  },
  primary: {backgroundColor: colors.green},
  light: {backgroundColor: colors.mint},
  outline: {borderColor: colors.line, borderWidth: 1},
  danger: {backgroundColor: colors.peach},
  compact: {minHeight: 44, paddingHorizontal: 9, gap: 5, borderRadius: 13},
  buttonText: {fontSize: 15, fontWeight: '700', flexShrink: 1},
  compactText: {fontSize: 14},
  disabled: {opacity: .5},
  pressed: {opacity: .66},
});
