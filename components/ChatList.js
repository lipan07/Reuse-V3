import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  View, Text, FlatList, StyleSheet, TouchableOpacity, Dimensions,
  ActivityIndicator, Image, Animated, Alert, Modal,
  TouchableWithoutFeedback, SafeAreaView, StatusBar, useWindowDimensions, Platform
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import BottomNavBar from './BottomNavBar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import moment from 'moment';
import { createEcho } from '../service/echo';
import { isMessageSeen, sameMessageId } from '../utils/chatUtils';
import { useNotification } from '../context/NotificationContext';
import { useTheme } from '../context/ThemeContext';
import { useAdSettings } from '../context/AdSettingsContext';
import { AD_SETTING_SLUGS } from '../constants/adSettingSlugs';
import { Swipeable } from 'react-native-gesture-handler';
import ModalScreen from './SupportElement/ModalScreen.js';
import {
  NativeAd,
  NativeAdView,
  NativeAsset,
  NativeAssetType,
  NativeMediaView,
  TestIds,
} from 'react-native-google-mobile-ads';

/** Native Advanced in-feed ad for ChatList */
const chatListFeedAdUnitId = __DEV__
  ? TestIds.NATIVE
  : (process.env.G_CHAT_LIST_FEED_NATIVE_AD_UNIT_ID || process.env.G_MY_ADS_FEED_NATIVE_AD_UNIT_ID || TestIds.NATIVE);

const ChatList = ({ navigation }) => {
  const { isAdEnabled } = useAdSettings();
  const { isDarkMode } = useTheme();
  const { width, height } = useWindowDimensions();
  const [chats, setChats] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isError, setIsError] = useState(false);
  const [loggedInUserId, setLoggedInUserId] = useState(null);
  const [onlineStatuses, setOnlineStatuses] = useState({});
  const swipeableRefs = useRef({});

  const [deleteModalVisible, setDeleteModalVisible] = useState(false);
  const [chatToDelete, setChatToDelete] = useState(null);
  const [successModalVisible, setSuccessModalVisible] = useState(false);

  const { resetNotificationCount } = useNotification();

  // Tablet Centering Logic
  const isLargeScreen = width > 768;
  const contentWidth = isLargeScreen ? 600 : '100%';
  const bottomSpacing = isLargeScreen ? height * 0.15 : 0;

  useFocusEffect(
    React.useCallback(() => {
      resetNotificationCount();
    }, [])
  );

  useEffect(() => {
    AsyncStorage.getItem('userId').then(setLoggedInUserId);
  }, []);

  const getOtherUserId = useCallback((chat) => {
    if (!loggedInUserId) return null;
    return chat.other_person?.id;
  }, [loggedInUserId]);

  // RESTORED REALTIME LOGIC FROM FIRST SCRIPT
  useEffect(() => {
    let echoInstance;
    let channelInstances = [];

    const setupEcho = async () => {
      const userId = await AsyncStorage.getItem('userId');
      echoInstance = await createEcho();

      chats.forEach(chat => {
        const otherUserId = getOtherUserId(chat);

        // Listen for user status updates
        if (otherUserId) {
          const peerId = String(otherUserId);
          const channelOne = echoInstance.channel(`userStatus.${peerId}`);
          channelOne.listen('.UserStatusChanged', (data) => {
            setOnlineStatuses(prev => ({
              ...prev,
              [peerId]: { status: data.status },
            }));
          });
          channelInstances.push(channelOne);
        }

        const channel = echoInstance.channel(`chat.${String(chat.id)}`);
        // Listen for new messages
        channel.listen('.MessageSent', (data) => {
          setChats(prevChats =>
            prevChats.map(c =>
              c.id === chat.id
                ? { ...c, last_message: data }
                : c
            )
          );
        });
        // Listen for seen updates
        channel.listen('.MessageSeen', (data) => {
          setChats(prevChats =>
            prevChats.map(c => {
              if (c.id !== chat.id || !c.last_message) return c;
              if (!sameMessageId(c.last_message.id, data.id)) return c;
              return {
                ...c,
                last_message: {
                  ...c.last_message,
                  is_seen: 1,
                },
              };
            })
          );
        });
        channelInstances.push(channel);
      });
    };

    if (chats.length > 0) {
      setupEcho();
    }

    return () => {
      if (echoInstance && channelInstances.length) {
        channelInstances.forEach((channel) => {
          echoInstance.leave(channel.name);
        });
      }
    };
  }, [chats, getOtherUserId]);

  const getAllChat = async () => {
    try {
      setIsLoading(true);
      setIsError(false);
      const token = await AsyncStorage.getItem('authToken');
      console.log('Get chats from url: ', `${process.env.BASE_URL}/chats`);
      const response = await fetch(`${process.env.BASE_URL}/chats`, {
        method: 'GET',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
      });
      if (!response.ok) throw new Error('Failed to fetch');
      const data = await response.json();
      console.log('Get chats response: ', data);
      setChats(Array.isArray(data?.data) ? data.data : []);
    } catch (error) {
      setIsError(true);
    } finally {
      setIsLoading(false);
    }
  };

  useFocusEffect(
    React.useCallback(() => {
      getAllChat();
    }, [])
  );

  const deleteChat = async () => {
    if (!chatToDelete) return;
    try {
      const token = await AsyncStorage.getItem('authToken');
      const response = await fetch(`${process.env.BASE_URL}/chats/${chatToDelete.id}`, {
        method: 'DELETE',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
      });
      if (response.ok) {
        await getAllChat();
        setSuccessModalVisible(true);
        setTimeout(() => setSuccessModalVisible(false), 2000);
      }
    } finally {
      setDeleteModalVisible(false);
      setChatToDelete(null);
    }
  };

  const swipeDeleteTrayWidth = 78;

  const renderRightActions = (progress, dragX, chat) => {
    const scale = dragX.interpolate({
      inputRange: [-swipeDeleteTrayWidth, 0],
      outputRange: [1, 0.72],
      extrapolate: 'clamp',
    });
    const opacity = dragX.interpolate({
      inputRange: [-swipeDeleteTrayWidth, -24, 0],
      outputRange: [1, 0.85, 0],
      extrapolate: 'clamp',
    });
    return (
      <View
        style={[
          styles.deleteSwipeTray,
          { width: swipeDeleteTrayWidth },
          isDarkMode && styles.deleteSwipeTrayDark,
        ]}
      >
        <TouchableOpacity
          style={styles.deleteSwipeHit}
          onPress={() => {
            swipeableRefs.current[chat.id]?.close();
            setChatToDelete({ id: chat.id, title: chat.post?.title });
            setDeleteModalVisible(true);
          }}
          activeOpacity={0.75}
          accessibilityRole="button"
          accessibilityLabel="Delete chat"
        >
          <Animated.View
            style={[
              styles.deleteSwipeCircle,
              isDarkMode && styles.deleteSwipeCircleDark,
              { transform: [{ scale }], opacity },
            ]}
          >
            <MaterialIcons name="delete-outline" size={21} color="#fff" />
          </Animated.View>
        </TouchableOpacity>
      </View>
    );
  };

  const useBlink = () => {
    const opacity = useRef(new Animated.Value(1)).current;
    useEffect(() => {
      Animated.loop(Animated.sequence([
        Animated.timing(opacity, { toValue: 0.2, duration: 500, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 500, useNativeDriver: true }),
      ])).start();
    }, [opacity]);
    return opacity;
  };

  const BlinkText = ({ children }) => {
    const opacity = useBlink();
    return <Animated.Text style={[styles.onlineText, { opacity }]}>{children}</Animated.Text>;
  };

  const renderChatItem = ({ item: chat }) => {
    const postImage = chat.post?.image?.url || 'https://cdn-icons-png.flaticon.com/512/3135/3135715.png';
    const isSeen = isMessageSeen(chat.last_message?.is_seen);

    // Exact status logic from script 1
    const otherPersonStatusObj = onlineStatuses[chat.other_person?.id] || {};
    const otherPersonStatus = otherPersonStatusObj.status || chat.other_person?.status || 'offline';
    const isDeleted = chat.post?.status === 'deleted';
    const chatDeletedForMe = !!chat.deleted_for_me;

    return (
      <Swipeable
        ref={ref => (swipeableRefs.current[chat.id] = ref)}
        renderRightActions={(p, d) => renderRightActions(p, d, chat)}
        enabled={!isDeleted && !chatDeletedForMe}
        childrenContainerStyle={styles.swipeableChild}
      >
        <TouchableOpacity
          style={[styles.chatCard, isDeleted && styles.deletedCard, isDarkMode && styles.darkChatCard]}
          onPress={() => !isDeleted && navigation.navigate('ChatBox', {
            chatId: chat.id,
            postId: chat.post_id,
            postTitle: chat.post?.title,
            postImage,
            buyerId: chat.buyer_id,
            sellerId: chat.seller_id,
            otherUserId: chat.other_person?.id,
            otherUserName: chat.other_person?.name,
          })}
        >
          <View style={styles.avatarWrapper}>
            <Image source={{ uri: postImage }} style={[styles.avatar, isDarkMode && styles.darkAvatar]} />
            <View style={[styles.statusDot, { backgroundColor: otherPersonStatus === 'online' ? '#22c55e' : '#cbd5e1' }]} />
          </View>
          <View style={styles.chatContent}>
            <View style={styles.chatHeader}>
              <View style={styles.titleRow}>
                <Text
                  style={[
                    styles.chatTitle,
                    !isSeen ? styles.boldTxt : styles.dimTxt,
                    isDarkMode && (!isSeen ? styles.darkBoldTxt : styles.darkDimTxt),
                    chatDeletedForMe && styles.chatTitleMuted,
                  ]}
                  numberOfLines={1}
                >
                  {chat.post?.title || 'No Title'}
                </Text>
                {chatDeletedForMe && (
                  <View style={[styles.deletedBadge, isDarkMode && styles.darkDeletedBadge]}>
                    <Text style={[styles.deletedBadgeText, isDarkMode && styles.darkDeletedBadgeText]}>Deleted</Text>
                  </View>
                )}
              </View>
              <Text style={[styles.timeText, isDarkMode && styles.darkTimeText]}>
                {chat.last_message ? moment(chat.last_message.created_at).fromNow(true) : ''}
              </Text>
            </View>
            <View style={styles.msgRow}>
              <Text
                style={[
                  styles.msgText,
                  !isSeen ? styles.boldTxt : styles.dimTxt,
                  isDarkMode && (!isSeen ? styles.darkBoldTxt : styles.darkDimTxt),
                ]}
                numberOfLines={1}
              >
                {chat.last_message?.message || 'New inquiry'}
              </Text>
              {chat.last_message && (
                <MaterialIcons
                  name={isMessageSeen(chat.last_message.is_seen) ? 'done-all' : 'done'}
                  size={14}
                  color={isMessageSeen(chat.last_message.is_seen) ? '#6366f1' : '#94a3b8'}
                  style={{ marginLeft: 4 }}
                />
              )}
            </View>
            <View style={styles.footerRow}>
              <Text style={[styles.userName, isDarkMode && styles.darkUserName]}>{chat.other_person?.name}</Text>
              <View style={styles.statusRow}>
                <View style={[styles.miniDot, { backgroundColor: otherPersonStatus === 'online' ? '#22c55e' : '#cbd5e1' }]} />
                {otherPersonStatus === 'online' ? <BlinkText>Online</BlinkText> : <Text style={[styles.offlineText, isDarkMode && styles.darkOfflineText]}>Offline</Text>}
              </View>
            </View>
          </View>
        </TouchableOpacity>
      </Swipeable>
    );
  };

  const ChatListNativeAd = () => {
    const [nativeAd, setNativeAd] = useState(null);
    const adRef = useRef(null);

    useEffect(() => {
      let mounted = true;
      NativeAd.createForAdRequest(chatListFeedAdUnitId)
        .then((ad) => {
          adRef.current = ad;
          if (!mounted) {
            try { ad.destroy(); } catch (_) { }
            return;
          }
          setNativeAd(ad);
        })
        .catch((e) => {
          console.warn('ChatList native ad load failed:', e);
        });
      return () => {
        mounted = false;
        try { adRef.current?.destroy?.(); } catch (_) { }
        adRef.current = null;
      };
    }, []);

    if (!nativeAd) return null;

    return (
      <View style={[styles.inlineAdContainer, isDarkMode && styles.darkInlineAdContainer]}>
        <View style={[styles.nativeAdCard, isDarkMode && styles.darkNativeAdCard]}>
          <NativeAdView nativeAd={nativeAd}>
            <NativeAsset assetType={NativeAssetType.IMAGE}>
              <NativeMediaView style={[styles.nativeMedia, isDarkMode && styles.darkNativeMedia]} resizeMode="cover" />
            </NativeAsset>
            <NativeAsset assetType={NativeAssetType.HEADLINE}>
              <Text style={[styles.nativeHeadline, isDarkMode && styles.darkNativeHeadline]} numberOfLines={2} />
            </NativeAsset>
            <NativeAsset assetType={NativeAssetType.BODY}>
              <Text style={[styles.nativeBody, isDarkMode && styles.darkNativeBody]} numberOfLines={2} />
            </NativeAsset>
            <NativeAsset assetType={NativeAssetType.CALL_TO_ACTION}>
              <Text style={styles.nativeCtaText} />
            </NativeAsset>
          </NativeAdView>
        </View>
      </View>
    );
  };

  /** Insert a native ad after every 5 chat items */
  const listData = useMemo(() => {
    const rows = [];
    let adInserted = false;
    const showNative = isAdEnabled(AD_SETTING_SLUGS.CHAT_LIST_NATIVE);
    chats.forEach((chat, index) => {
      rows.push({ kind: 'chat', chat });
      if (showNative && (index + 1) % 5 === 0) {
        rows.push({ kind: 'ad', adKey: `chat-ad-${chat.id}-${index}` });
        adInserted = true;
      }
    });
    if (showNative && chats.length > 0 && !adInserted) {
      rows.push({ kind: 'ad', adKey: 'chat-ad-fallback' });
    }
    return rows;
  }, [chats, isAdEnabled]);

  const renderListItem = ({ item }) => {
    if (item.kind === 'ad') {
      return <ChatListNativeAd />;
    }
    return renderChatItem({ item: item.chat });
  };

  return (
    <SafeAreaView style={[styles.container, isDarkMode && styles.darkContainer]}>
      <StatusBar
        barStyle={isDarkMode ? 'light-content' : 'dark-content'}
        backgroundColor={isDarkMode ? '#121212' : '#FFFFFF'}
      />
      <View style={[styles.header, { width: contentWidth, alignSelf: 'center' }]}>
        <Text style={[styles.headerTitle, isDarkMode && styles.darkHeaderTitle]}>Messages</Text>
      </View>
      <FlatList
        data={listData}
        renderItem={renderListItem}
        keyExtractor={(item) => (item.kind === 'ad' ? item.adKey : item.chat.id.toString())}
        contentContainerStyle={[styles.listContainer, { width: contentWidth, alignSelf: 'center', paddingBottom: bottomSpacing + 100 }]}
        showsVerticalScrollIndicator={false}
        removeClippedSubviews={false}
        ListFooterComponent={isLoading && <ActivityIndicator color="#6366f1" style={{ marginVertical: 20 }} />}
      />
      <BottomNavBar />
      <Modal visible={deleteModalVisible} transparent animationType="fade">
        <TouchableWithoutFeedback onPress={() => setDeleteModalVisible(false)}>
          <View style={styles.modalOverlay}>
            <View style={[styles.confirmBox, isDarkMode && styles.darkConfirmBox]}>
              <Text style={[styles.confirmTitle, isDarkMode && styles.darkConfirmTitle]}>
                Remove this chat from your inbox?
              </Text>
              <View style={styles.modalActions}>
                <TouchableOpacity style={[styles.cBtn, isDarkMode && styles.darkCBtn]} onPress={() => setDeleteModalVisible(false)}><Text style={[styles.cBtnTxt, isDarkMode && styles.darkCBtnTxt]}>Cancel</Text></TouchableOpacity>
                <TouchableOpacity style={styles.dBtn} onPress={deleteChat}><Text style={styles.dBtnTxt}>Delete</Text></TouchableOpacity>
              </View>
            </View>
          </View>
        </TouchableWithoutFeedback>
      </Modal>
      <ModalScreen
        visible={successModalVisible}
        type="success"
        title="Removed"
        message="This chat was removed from your inbox. You can still open it to read history."
        onClose={() => setSuccessModalVisible(false)}
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FFFFFF' },
  header: { paddingHorizontal: 24, paddingVertical: 15 },
  headerTitle: { fontSize: 24, fontWeight: '800', color: '#1e293b' },
  listContainer: { paddingHorizontal: 20 },
  inlineAdContainer: {
    width: '100%',
    alignItems: 'center',
    paddingVertical: 10,
  },
  nativeAdCard: {
    width: '100%',
    backgroundColor: '#fff',
    borderRadius: 12,
    padding: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: '#E5E7EB',
  },
  nativeMedia: {
    width: '100%',
    height: 100,
    borderRadius: 8,
    marginBottom: 8,
    backgroundColor: '#f1f5f9',
  },
  nativeHeadline: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
    marginBottom: 4,
  },
  nativeBody: {
    fontSize: 11,
    color: '#64748b',
    lineHeight: 15,
    marginBottom: 8,
  },
  nativeCtaText: {
    alignSelf: 'flex-start',
    fontSize: 11,
    fontWeight: '800',
    color: '#FFF',
    backgroundColor: '#6366f1',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  swipeableChild: {
    overflow: 'visible',
  },
  chatCard: {
    flexDirection: 'row',
    paddingTop: 16,
    paddingBottom: 18,
    paddingRight: 4,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    alignItems: 'center',
    overflow: 'visible',
  },
  avatarWrapper: { position: 'relative', marginRight: 16 },
  avatar: { width: 54, height: 54, borderRadius: 16, backgroundColor: '#f1f5f9' },
  statusDot: { position: 'absolute', bottom: -1, right: -1, width: 14, height: 14, borderRadius: 7, borderWidth: 2.5, borderColor: '#FFF', zIndex: 5 },
  chatContent: { flex: 1, paddingRight: 10, overflow: 'visible' },
  chatHeader: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 2, alignItems: 'flex-start' },
  titleRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: 0,
    marginRight: 8,
    gap: 8,
  },
  chatTitle: { fontSize: 15, flex: 1, minWidth: 0 },
  chatTitleMuted: { opacity: 0.72 },
  deletedBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: '#fee2e2',
    flexShrink: 0,
  },
  deletedBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#b91c1c',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  darkDeletedBadge: { backgroundColor: 'rgba(127, 29, 29, 0.35)' },
  darkDeletedBadgeText: { color: '#fecaca' },
  boldTxt: { color: '#0f172a', fontWeight: '800' },
  dimTxt: { color: '#94a3b8', fontWeight: '500' },
  timeText: { fontSize: 11, color: '#94a3b8' },
  msgRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 8, overflow: 'visible' },
  msgText: { fontSize: 14, lineHeight: 20, flex: 1, includeFontPadding: false },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
    paddingTop: 4,
    paddingBottom: 2,
    gap: 12,
  },
  userName: {
    fontSize: 12,
    color: '#6366f1',
    fontWeight: '700',
    flex: 1,
    minWidth: 0,
    marginRight: 4,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    gap: 6,
    paddingLeft: 4,
  },
  miniDot: { width: 6, height: 6, borderRadius: 3 },
  onlineText: {
    fontSize: 10,
    lineHeight: 13,
    color: '#22c55e',
    fontWeight: '800',
    textTransform: 'uppercase',
    includeFontPadding: false,
  },
  offlineText: {
    fontSize: 10,
    lineHeight: 13,
    color: '#94a3b8',
    fontWeight: '700',
    textTransform: 'uppercase',
    includeFontPadding: false,
  },
  deleteSwipeTray: {
    alignSelf: 'stretch',
    justifyContent: 'center',
    alignItems: 'center',
    paddingLeft: 6,
    paddingRight: 4,
    backgroundColor: '#fff5f5',
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: '#fecaca',
  },
  deleteSwipeTrayDark: {
    backgroundColor: 'rgba(127, 29, 29, 0.14)',
    borderLeftColor: 'rgba(248, 113, 113, 0.35)',
  },
  deleteSwipeHit: {
    flex: 1,
    width: '100%',
    justifyContent: 'center',
    alignItems: 'center',
  },
  deleteSwipeCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#ef4444',
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteSwipeCircleDark: {
    backgroundColor: '#dc2626',
  },
  deletedCard: { opacity: 0.4 },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.5)', justifyContent: 'center', alignItems: 'center' },
  confirmBox: { backgroundColor: '#FFF', padding: 24, borderRadius: 28, width: 320, alignItems: 'center' },
  confirmTitle: { fontSize: 18, fontWeight: '800', color: '#1e293b', marginBottom: 20 },
  modalActions: { flexDirection: 'row', gap: 12 },
  cBtn: { flex: 1, paddingVertical: 14, backgroundColor: '#f1f5f9', borderRadius: 12, alignItems: 'center' },
  dBtn: { flex: 1, paddingVertical: 14, backgroundColor: '#ef4444', borderRadius: 12, alignItems: 'center' },
  cBtnTxt: { color: '#475569', fontWeight: '700' },
  dBtnTxt: { color: '#FFF', fontWeight: '700' },
  darkContainer: { backgroundColor: '#121212' },
  darkHeaderTitle: { color: '#f1f5f9' },
  darkChatCard: { borderBottomColor: '#334155' },
  darkAvatar: { backgroundColor: '#334155' },
  darkBoldTxt: { color: '#f1f5f9' },
  darkDimTxt: { color: '#94a3b8' },
  darkTimeText: { color: '#64748b' },
  darkUserName: { color: '#a5b4fc' },
  darkOfflineText: { color: '#64748b' },
  darkNativeAdCard: {
    backgroundColor: '#0f172a',
    borderColor: '#334155',
  },
  darkNativeMedia: { backgroundColor: '#1e293b' },
  darkNativeHeadline: { color: '#f8fafc' },
  darkNativeBody: { color: '#94a3b8' },
  darkConfirmBox: { backgroundColor: '#1e293b' },
  darkConfirmTitle: { color: '#f1f5f9' },
  darkCBtn: { backgroundColor: '#334155' },
  darkCBtnTxt: { color: '#e2e8f0' },
  darkInlineAdContainer: { backgroundColor: '#121212' },
});

export default ChatList;